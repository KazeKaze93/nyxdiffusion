"""The weights of a GGUF model under the core's own memory (comfy_aimdo, "dynamic VRAM").

ComfyUI-GGUF puts its models under ComfyUI's older patcher. There a weight is unpacked at every
step, the LoRAs are computed on it at every step, and what does not fit on the card is copied to it
at every step, one layer after another, with the card waiting. A .safetensors model has none of
that: the core reads its layers ahead and keeps on the card what fits.

Here a GGUF model gets the same. The file is read by ComfyUI-GGUF (its names, its formulas of
unpacking), and the core moves the packed bytes. What differs from the core is one step, in
resolve(): the bytes that reached the card are unpacked there. When the whole model fits on the card
unpacked, a layer is unpacked once, with its LoRAs on, and kept so. Otherwise the card keeps the
packed bytes, and a layer is unpacked at each step, as ComfyUI-GGUF does. The numbers are the same
in all three cases, so the pictures are.

Imports torch and the core inside functions: this file is read by hosts without them.
"""

import threading

try:
    from typing import Any, Dict  # noqa: F401
except ImportError:  # pragma: no cover
    pass

LEAST = 64 * 1024  # a weight of fewer values is unpacked when the model is loaded: the core puts small layers on the card by itself
SHAPE_READ = 1024  # so is one with a side shorter than this: the way in and out, whose shape the core reads to count a model's channels


class Packed(object):
    """What a layer's packed weight is: GGUF's type, the shape and the type it is unpacked to."""

    def __init__(self, unpack, kind, shape, dtype):
        self._unpack, self.kind, self.shape, self.dtype = unpack, kind, shape, dtype

    def unpack(self, raw, dtype):
        return self._unpack(raw, self.kind, self.shape, dtype=None).to(dtype)

    def places(self, bias):
        """What the unpacked weight and its bias take, as the core counts it."""
        import comfy.memory_management as memory

        return [memory.TensorGeometry(shape=self.shape, dtype=self.dtype),
                None if bias is None else memory.TensorGeometry(shape=bias.shape, dtype=self.dtype)]


def can():
    # type: () -> bool
    """Whether the core runs with its dynamic memory on this card."""
    import comfy.memory_management
    import comfy.model_management
    import comfy.model_patcher

    device = comfy.model_management.get_torch_device()
    return bool(getattr(comfy.memory_management, "aimdo_enabled", False)) and comfy.model_management.is_device_cuda(device) \
        and comfy.model_patcher.CoreModelPatcher is getattr(comfy.model_patcher, "ModelPatcherDynamic", None)


def read(path, reader, loader, tensor_class, torch_types):
    """(tensors, metadata) of a .gguf file: ComfyUI-GGUF's reading of it, over a map of the file the
    core can read from by itself (as comfy.utils.load_safetensors makes one), so that the weights go
    from the disk to the card without a copy of the program's own in between."""
    import ctypes
    import os
    import warnings

    import comfy.memory_management
    import comfy_aimdo.model_mmap
    import torch

    found, extra = loader(path)
    where = dict((one.name, (int(one.data_offset), int(one.n_bytes))) for one in reader(path).tensors)
    prefix = "model.diffusion_model."
    mapped = comfy_aimdo.model_mmap.ModelMMAP(path)
    view = memoryview((ctypes.c_uint8 * os.path.getsize(path)).from_address(mapped.get()))
    handle, lock = mapped.get_file_handle(), threading.Lock()
    tensors = {}
    for name, tensor in found.items():
        start, size = where.get(name) or where[prefix + name]
        kind = getattr(tensor, "tensor_type", None)
        if not size or kind is None or not isinstance(tensor, tensor_class):  # one ComfyUI-GGUF unpacked while reading: a row of BF16
            tensors[name] = tensor.as_subclass(torch.Tensor)
            continue
        shape = tuple(tensor.tensor_shape)
        with warnings.catch_warnings():
            warnings.filterwarnings("ignore", message="The given buffer is not writable")
            data = torch.frombuffer(view[start:start + size], dtype=torch_types.get(kind, torch.uint8))
        storage = data.untyped_storage()
        storage._comfy_tensor_file_slice = comfy.memory_management.TensorFileSlice(handle, lock, start, size)
        storage._comfy_tensor_mmap_refs = (mapped, view)
        if kind in torch_types:
            tensors[name] = data.view(shape)
        else:
            raw = tuple(tensor.as_subclass(torch.Tensor).shape)
            tensors[name] = tensor_class(data.view(raw), tensor_type=kind, tensor_shape=torch.Size(shape))
    from . import read_files

    read_files.mapped(path, tensors)
    return tensors, extra.get("metadata", {})


def load(path, pack, again, said=None):
    """The model of a .gguf file under the core's dynamic patcher. `pack` is ComfyUI-GGUF's package,
    `again` loads the same file under the older patcher (the core asks for it where it must), `said` is
    metadata the file itself lacks."""
    import importlib

    import comfy.ops
    import comfy.sd
    import comfy.storage
    import gguf
    import torch

    loading, unpacking, ops = (importlib.import_module("%s.%s" % (pack, part)) for part in ("loader", "dequant", "ops"))
    from . import read_files

    read_files.note(path)
    kinds = gguf.GGMLQuantizationType
    tensors, metadata = read(path, gguf.GGUFReader, loading.gguf_sd_loader, ops.GGMLTensor,
                             {kinds.F32: torch.float32, kinds.F16: torch.float16, kinds.BF16: torch.bfloat16})
    comfy.storage.annotate_state_dict(tensors, path)
    model = comfy.sd.load_diffusion_model_state_dict(tensors, model_options={"custom_operations": comfy.ops.manual_cast}, metadata=dict(metadata, **(said or {})))
    if model is None:
        raise RuntimeError("Could not detect the model type of %s" % path)

    def unpack(raw, kind, shape, dtype=None):
        if kind in unpacking.dequantize_functions:
            return unpacking.dequantize(raw, kind, shape, dtype=dtype)
        return torch.from_numpy(gguf.quants.dequantize(raw.cpu().numpy(), kind)).to(raw.device).reshape(shape)

    settle_in(model.model, ops.GGMLTensor, unpack, model.model.manual_cast_dtype or model.model.get_dtype())
    install()
    model.__class__ = patcher_class()
    model.cached_patcher_init = (lambda disable_dynamic=False: again(), ())
    return model


def settle_in(model, tensor_class, unpack, dtype):
    """Every packed weight of a linear layer becomes plain bytes with a Packed beside them; one that
    is small, whose shape the core may ask for, or no linear layer's, is unpacked here."""
    import torch

    for module in list(model.modules()):
        for name, value in list(module.named_parameters(recurse=False)):
            if not isinstance(value, tensor_class):
                continue
            packed = Packed(unpack, value.tensor_type, torch.Size(value.tensor_shape), dtype)
            raw = value.data.as_subclass(torch.Tensor)
            if name == "weight" and isinstance(module, torch.nn.Linear) and packed.shape.numel() >= LEAST and min(packed.shape) >= SHAPE_READ:
                module.gguf = packed
                module.weight = torch.nn.Parameter(raw, requires_grad=False)
            else:
                setattr(module, name, torch.nn.Parameter(packed.unpack(raw, dtype), requires_grad=False))


def unpack_for_good(module):
    """A layer as if its file had held it unpacked: for a LoRA that changes the size of a weight."""
    import torch

    module.weight = torch.nn.Parameter(module.gguf.unpack(module.weight.data, module.gguf.dtype), requires_grad=False)
    module.gguf = None
    for name in ("_v", "_v_signature", "_v_weight", "_v_bias", "_pins"):
        module.__dict__.pop(name, None)


_PATCHER = None  # type: Any


def patcher_class():
    """The core's dynamic patcher, which gives a layer the room of its unpacked weight when all of them fit on the card."""
    global _PATCHER
    if _PATCHER is not None:
        return _PATCHER
    import comfy.lora
    import comfy.memory_management as memory
    import comfy.model_management
    import comfy.model_patcher

    class GgufPatcher(comfy.model_patcher.ModelPatcherDynamic):
        def load(self, *args, **kwargs):
            layers = [(name, one) for name, one in self.model.named_modules() if getattr(one, "gguf", None) is not None]
            for name, one in list(layers):
                key = name + ".weight"
                if key in self.patches and comfy.lora.calculate_shape(self.patches[key], one.weight, key) != one.weight.shape:
                    unpack_for_good(one)
                    layers.remove((name, one))
            sizes = [memory.vram_aligned_size(one.gguf.places(one.bias)) for _, one in layers]
            if sum(sizes) <= comfy.model_management.maximum_vram_for_weights(self.load_device):
                room = self._vbar_get(create=True)
                for (_, one), size in zip(layers, sizes):
                    if room is not None and not hasattr(one, "_v"):
                        one._v = room.alloc(size)
            super(GgufPatcher, self).load(*args, **kwargs)
            # The core records a block as a graph of the card only where it knows the block's place as one
            # piece; the layers above were given theirs before the rest of their blocks.
            for one in self.model.modules():
                one.__dict__.pop("_v_block", None)

    _PATCHER = GgufPatcher
    return _PATCHER


def install():
    """Tell the core how a packed layer is made ready: resolve() for those, its own way for the rest."""
    import comfy.ops

    core = comfy.ops.resolve_cast_module_with_vbar
    if getattr(core, "gguf", False):
        return

    def resolve_cast_module_with_vbar(s, dtype, device, bias_dtype, compute_dtype, want_requant, return_weights=True):
        if s.__dict__.get("gguf") is None:
            return core(s, dtype, device, bias_dtype, compute_dtype, want_requant, return_weights=return_weights)
        return resolve(s, dtype, device, bias_dtype, return_weights)

    resolve_cast_module_with_vbar.gguf = True
    comfy.ops.resolve_cast_module_with_vbar = resolve_cast_module_with_vbar


def with_loras(module, name, value, device):
    """A weight or a bias with its LoRAs on it, computed as ComfyUI-GGUF computes them."""
    import comfy.lora
    import torch

    patch = module.__dict__.get(name + "_lowvram_function")
    if patch is None:
        return value
    ready = patch.prepared_patches
    if ready is None:  # the layer itself was on the card already, so the core brought nothing
        ready = patch.prepare(torch.empty((patch.memory_required(),), dtype=torch.uint8, device=device), None, copy=True, commit=False)
    return comfy.lora.calculate_weight(ready, value, patch.key)


def resolve(module, dtype, device, bias_dtype, return_weights):
    """The weight and the bias of a packed layer for this step. The core has brought its bytes to the
    card, unless they were there; what is to stay goes to the layer's own place."""
    import comfy.memory_management as memory
    import comfy_aimdo.torch

    packed, state = module.gguf, module._prefetch
    if state["resident"]:
        weight, bias = module._v_weight, module._v_bias
        kept = module._v_unpacked
    else:
        weight, bias = memory.interpret_gathered_like([module.weight, module.bias], state["xfer_dest"])
        kept = False
        if bias is not None:
            bias = with_loras(module, "bias", bias.to(packed.dtype, copy=True), device)
        module._v_signature = None
        if state["signature"] is not None:
            places = packed.places(module.bias)
            kept = module._v[2] >= memory.vram_aligned_size(places)
            home = comfy_aimdo.torch.aimdo_to_tensor(module._v, device)
            if kept:
                fresh = with_loras(module, "weight", packed.unpack(weight, packed.dtype), device)
            else:
                places[0], fresh = module.weight, weight
            stays, bias_stays = memory.interpret_gathered_like(places, home)
            if fresh.data_ptr() != stays.data_ptr():
                stays.copy_(fresh)
            if bias is not None:
                bias_stays.copy_(bias)
            weight, bias = stays, bias_stays
            module._v_weight, module._v_bias, module._v_unpacked = weight, bias, kept
            module._v_relayout = False
            module._v_signature = state["signature"]
            state["resident"] = True
    if not return_weights:
        return None
    if not kept:
        weight = with_loras(module, "weight", packed.unpack(weight, dtype), device)
    weight = weight.to(dtype)
    for change in getattr(module, "weight_function", []):
        weight = change(weight)
    if bias is not None:
        bias = bias.to(bias_dtype)
        for change in getattr(module, "bias_function", []):
            bias = change(bias)
    return weight, bias
