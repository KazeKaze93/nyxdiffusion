"""Speech: a text said aloud by VoxCPM2 (OpenBMB, Apache-2.0, LICENSE-voxcpm.txt), in a voice told
in words, in the voice of a sample, or in one the model finds by itself.

The networks are those of the package voxcpm 2.0.3, written again for inference only: no training,
LoRA or streaming code, no pydantic, librosa or transformers, and a cache of the length the text
needs in place of one of 8192 steps. The names of the weights are the authors'.

How: the text (and the sample, as the codec's latents) goes through a language model; at each step
of 0.16 s a small second one adds the sound's detail and a diffusion network draws four latents
from both, until the model says the text is over; the codec makes 48 kHz sound of them.

The files (FILES, from WHERE) go into the models' `voxcpm` folder, or a folder of their own in it.
Nothing is downloaded here."""

import itertools
import json
import math
import os
import re
from typing import Any, Callable, Dict, Iterable, List, Optional, Tuple

import torch
import torch.nn as nn
import torch.nn.functional as F
from torch.nn.utils import weight_norm

FILES = ("config.json", "tokenizer.json", "model.safetensors", "audiovae.pth")
WHERE = "openbmb/VoxCPM2"
NAME = "VoxCPM2"

PIECE = 300          # the most characters said in one go; a longer text is said in pieces
PAUSE = 0.25         # seconds of silence between two pieces, and between two paragraphs
PARAGRAPH = 0.6
SAMPLE_SECONDS = 30  # how much of a sample is listened to
TRIES = 3            # a piece that does not end by itself is said again, this many times in all
LOUD = 0.1           # how loud speech is made (-20 dB), and the most a quiet piece is raised (30 dB)
RAISED = 32.0
LONGEST = 6.0        # steps of sound a token of text may take before the piece counts as not ending

AUDIO_START, SAMPLE_START, SAMPLE_END = 101, 103, 104


# ------------------------------------------------------------ the files and the text

def folder_in(folders):
    # type: (Iterable[str]) -> Optional[str]
    """The first of the folders, or of the folders in them, with all the files of the model."""
    for folder in folders:
        inner = []
        if os.path.isdir(folder):
            inner = sorted(os.path.join(folder, name) for name in os.listdir(folder) if os.path.isdir(os.path.join(folder, name)))
        for one in [folder] + inner:
            if all(os.path.isfile(os.path.join(one, name)) for name in FILES) and _is_second(os.path.join(one, "config.json")):
                return one
    return None


def _is_second(config):
    """Whether a config is VoxCPM2's: the first VoxCPM has other networks."""
    try:
        with open(config, encoding="utf-8") as opened:
            return json.load(opened).get("architecture") == "voxcpm2"
    except (OSError, ValueError, AttributeError):
        return False


_ENDS = re.compile(r"(?<=[.!?…])[\"'»”’)\]]*\s+|(?<=[。！？])")
_BREAKS = re.compile(r"(?<=[,;:—])\s+|(?<=[，、；：])")


def _packed(parts, most):
    """Parts put together again as long as they fit into `most` characters."""
    packed = []  # type: List[str]
    for part in parts:
        if packed and len(packed[-1]) + 1 + len(part) <= most:
            packed[-1] = "%s %s" % (packed[-1], part) if packed[-1][-1:].isascii() or part[:1].isascii() else packed[-1] + part
        else:
            packed.append(part)
    return packed


def _split(text, pattern):
    """The text cut where the pattern matches; closing quotes caught by it stay with what they close."""
    parts, start = [], 0
    for found in pattern.finditer(text):
        end = found.start() + len(found.group().rstrip())
        parts.append(text[start:end])
        start = found.end()
    parts.append(text[start:])
    return [part.strip() for part in parts if part.strip()]


def pieces(text, most=PIECE):
    # type: (str, int) -> List[Tuple[str, float]]
    """The text in pieces the model says in one go, each with the seconds of silence after it:
    whole sentences while they fit, a longer one cut at its commas, then at its spaces."""
    found = []  # type: List[Tuple[str, float]]
    for paragraph in re.split(r"\n+", text):
        paragraph = re.sub(r"\s+", " ", paragraph).strip()
        if not re.search(r"\w", paragraph):
            continue  # a line of signs has nothing to say
        parts = []  # type: List[str]
        for sentence in _split(paragraph, _ENDS):
            if len(sentence) <= most:
                parts.append(sentence)
                continue
            for part in _packed(_split(sentence, _BREAKS), most):
                while len(part) > most:
                    cut = part.rfind(" ", 1, most + 1)
                    cut = cut if cut > 0 else most
                    parts.append(part[:cut].strip())
                    part = part[cut:].strip()
                if part:
                    parts.append(part)
        said = _packed(parts, most)
        found.extend((part, PAUSE if index < len(said) - 1 else PARAGRAPH) for index, part in enumerate(said))
    return found


def told(voice, text):
    # type: (str, str) -> str
    """A piece with the voice or the manner before it, the way the model was taught: "(voice)text"."""
    voice = re.sub(r"\s+", " ", re.sub(r"[()（）]", " ", voice)).strip()
    return "(%s)%s" % (voice, text) if voice else text


# ------------------------------------------------------------ the networks
#
# The layers are small and there are hundreds of them in a step of sound, so the time goes into
# starting each operation, not into the card's work: the fewer operations a layer has, the better.

class Norm(nn.Module):
    def __init__(self, size, eps):
        super().__init__()
        self.weight = nn.Parameter(torch.ones(size))
        self.eps = eps

    def forward(self, x):
        wide = torch.linalg.vector_norm(x, dim=-1, keepdim=True, dtype=torch.float32)
        return x * torch.rsqrt(wide * wide / x.shape[-1] + self.eps).to(x.dtype) * self.weight


def _turned(query, key, cos, sin):
    """Both turned by their places, in one go."""
    heads = query.shape[1]
    x = torch.cat((query, key), dim=1).float()
    first, second = x.chunk(2, dim=-1)
    x = torch.addcmul(x * cos, torch.cat((-second, first), dim=-1), sin).to(query.dtype)
    return x[:, :heads], x[:, heads:]


class Attention(nn.Module):
    def __init__(self, config):
        super().__init__()
        self.heads, self.pairs, self.size = config["num_attention_heads"], config["num_key_value_heads"], config["kv_channels"]
        hidden = config["hidden_size"]
        self.q_proj = nn.Linear(hidden, self.heads * self.size, bias=False)
        self.k_proj = nn.Linear(hidden, self.pairs * self.size, bias=False)
        self.v_proj = nn.Linear(hidden, self.pairs * self.size, bias=False)
        self.o_proj = nn.Linear(self.heads * self.size, hidden, bias=False)

    def forward(self, x, place, causal, cache, start):
        batch, length, _ = x.shape
        query = self.q_proj(x).view(batch, length, self.heads, self.size).transpose(1, 2)
        key = self.k_proj(x).view(batch, length, self.pairs, self.size).transpose(1, 2)
        value = self.v_proj(x).view(batch, length, self.pairs, self.size).transpose(1, 2)
        if place is not None:
            query, key = _turned(query, key, *place)
        if cache is not None:
            keys, values = cache
            keys[:, :, start:start + length], values[:, :, start:start + length] = key, value
            key, value = keys[:, :, :start + length], values[:, :, :start + length]
        times = self.heads // self.pairs
        if times > 1:
            key, value = (one.unsqueeze(2).expand(-1, -1, times, -1, -1).flatten(1, 2) for one in (key, value))
        if x.device.type == "mps":  # a fault of Apple's MPS with others (pytorch issue 163597)
            query, key, value = query.contiguous(), key.contiguous(), value.contiguous()
        made = F.scaled_dot_product_attention(query, key, value, is_causal=causal and length > 1)
        return self.o_proj(made.transpose(1, 2).reshape(batch, length, -1))


class Mlp(nn.Module):
    def __init__(self, config):
        super().__init__()
        hidden, inner = config["hidden_size"], config["intermediate_size"]
        self.gate_proj = nn.Linear(hidden, inner, bias=False)
        self.up_proj = nn.Linear(hidden, inner, bias=False)
        self.down_proj = nn.Linear(inner, hidden, bias=False)

    def forward(self, x):
        return self.down_proj(F.silu(self.gate_proj(x)) * self.up_proj(x))


class Layer(nn.Module):
    def __init__(self, config):
        super().__init__()
        self.self_attn = Attention(config)
        self.mlp = Mlp(config)
        self.input_layernorm = Norm(config["hidden_size"], config["rms_norm_eps"])
        self.post_attention_layernorm = Norm(config["hidden_size"], config["rms_norm_eps"])
        self.scale = config["scale_depth"] / math.sqrt(config["num_hidden_layers"]) if config.get("use_mup") else 1.0

    def forward(self, x, place, causal, cache, start):
        x = torch.add(x, self.self_attn(self.input_layernorm(x), place, causal, cache, start), alpha=self.scale)
        return torch.add(x, self.mlp(self.post_attention_layernorm(x)), alpha=self.scale)


class Transformer(nn.Module):
    """MiniCPM4: with a cache (`remember`) it goes on from what it has read."""

    def __init__(self, config, words=0, places=True):
        super().__init__()
        self.config = config
        self.embed_tokens = nn.Embedding(words, config["hidden_size"]) if words else nn.Identity()
        self.layers = nn.ModuleList([Layer(config) for _ in range(config["num_hidden_layers"])])
        self.norm = Norm(config["hidden_size"], config["rms_norm_eps"])
        self.places = places
        self.cache, self.read = None, 0  # type: Any, int
        self._turns = None  # type: Any

    def remember(self, length, device, kind):
        shape = (1, self.config["num_key_value_heads"], length, self.config["kv_channels"])
        self.cache = [(torch.zeros(shape, device=device, dtype=kind), torch.zeros(shape, device=device, dtype=kind)) for _ in self.layers]
        self.read = 0

    def forget(self):
        self.cache, self.read = None, 0

    def _place(self, start, length, x):
        """The turns of the places from `start`: a table worked out once, longer when it is needed."""
        table = self._turns
        if table is None or table[0].shape[0] < start + length or table[0].device != x.device or table[0].dtype != x.dtype:
            table = self._turns = self._table(max(64, 2 * (start + length)), x)
        return table[0][start:start + length], table[1][start:start + length]

    def _table(self, count, x):
        config, size = self.config, self.config["kv_channels"]
        rope = config["rope_scaling"]
        whole, usual = config["max_position_embeddings"], rope["original_max_position_embeddings"]
        factors = torch.tensor(rope["long_factor"] if whole > usual else rope["short_factor"], dtype=torch.float32, device=x.device)
        turns = 1.0 / (config["rope_theta"] ** (torch.arange(0, size, 2, device=x.device).float() / size))
        angles = torch.outer(torch.arange(count, device=x.device).float(), 1.0 / factors) * turns
        angles = torch.cat((angles, angles), dim=-1)
        scale = math.sqrt(1 + math.log(whole / usual) / math.log(usual))
        # The authors' model keeps these in the weights' precision, and the model was judged so.
        return (angles.cos() * scale).to(x.dtype), (angles.sin() * scale).to(x.dtype)

    def forward(self, x, causal=True):
        length = x.shape[1]
        place = self._place(self.read, length, x) if self.places else None
        for index, layer in enumerate(self.layers):
            x = layer(x, place, causal, self.cache[index] if self.cache else None, self.read)
        if self.cache:
            self.read += length
        return self.norm(x)


class PieceReader(nn.Module):
    """Four latents of the sound read as one step of the language model."""

    def __init__(self, config, latents):
        super().__init__()
        self.special_token = nn.Parameter(torch.randn(1, 1, 1, config["hidden_size"]))
        self.in_proj = nn.Linear(latents, config["hidden_size"])
        self.encoder = Transformer(config)

    def forward(self, x):
        batch, steps = x.shape[:2]
        x = torch.cat([self.special_token.expand(batch, steps, 1, -1), self.in_proj(x)], dim=2)
        return self.encoder(x.flatten(0, 1), causal=False)[:, 0].view(batch, steps, -1)


class TimeMlp(nn.Module):
    def __init__(self, size):
        super().__init__()
        self.linear_1 = nn.Linear(size, size)
        self.linear_2 = nn.Linear(size, size)

    def forward(self, x):
        return self.linear_2(F.silu(self.linear_1(x)))


class Drawer(nn.Module):
    """The diffusion network: which way four latents go at a time."""

    def __init__(self, config, latents):
        super().__init__()
        size = config["hidden_size"]
        self.in_proj, self.cond_proj, self.out_proj = nn.Linear(latents, size), nn.Linear(latents, size), nn.Linear(size, latents)
        self.time_mlp, self.delta_time_mlp = TimeMlp(size), TimeMlp(size)
        self.decoder = Transformer(config)
        self.size = size

    def _time(self, at):
        half = self.size // 2
        waves = torch.exp(torch.arange(half, dtype=at.dtype, device=at.device) * -(math.log(10000) / (half - 1)))
        waves = 1000 * at.unsqueeze(1) * waves.unsqueeze(0)
        return torch.cat((waves.sin(), waves.cos()), dim=-1)

    def forward(self, x, told, at, before):
        x, before = self.in_proj(x), self.cond_proj(before)
        time = self.time_mlp(self._time(at).to(x.dtype)) + self.delta_time_mlp(self._time(torch.zeros_like(at)).to(x.dtype))
        told = told.view(x.shape[0], -1, x.shape[-1])
        whole = self.decoder(torch.cat([told, time.unsqueeze(1), before, x], dim=1), causal=False)
        return self.out_proj(whole[:, -x.shape[1]:])


class Flow(nn.Module):
    def __init__(self, estimator):
        super().__init__()
        self.estimator = estimator

    def forward(self, told, before, steps, cfg):
        """Four latents [1, 4, 64] drawn from noise: Euler steps with CFG-Zero*, the first one idle."""
        batch, length, latents = before.shape
        # The noise lies as in the authors' code (latents before steps), so that a seed gives the same voice.
        x = torch.randn((batch, latents, length), device=told.device, dtype=told.dtype).transpose(1, 2)
        times = torch.linspace(1, 0, steps + 1, device=told.device, dtype=told.dtype)
        times = times + (torch.cos(torch.pi / 2 * times) - 1 + times)
        at, step = times[0], times[0] - times[1]
        idle = max(1, int(len(times) * 0.04))
        both_told, both_before = torch.cat([told, torch.zeros_like(told)]), torch.cat([before, before])
        for index in range(1, len(times)):
            if index > idle:
                with_it, without = self.estimator(torch.cat([x, x]), both_told, at.expand(2 * batch), both_before).chunk(2)
                flat, plain = with_it.transpose(1, 2).reshape(batch, -1), without.transpose(1, 2).reshape(batch, -1)
                share = ((flat * plain).sum(1, keepdim=True) / ((plain ** 2).sum(1, keepdim=True) + 1e-8)).view(batch, 1, 1)
                x = x - step * (without * share + cfg * (with_it - without * share))
            at = at - step
            if index < len(times) - 1:
                step = at - times[index + 1]
        return x


class Rounded(nn.Module):
    def __init__(self, size, inner, scale):
        super().__init__()
        self.in_proj, self.out_proj, self.scale = nn.Linear(size, inner), nn.Linear(inner, size), scale

    def forward(self, x):
        return self.out_proj(torch.round(torch.tanh(self.in_proj(x)) * self.scale) / self.scale)


class Voice(nn.Module):
    """The whole of VoxCPM2 but its codec."""

    def __init__(self, config):
        super().__init__()
        main = config["lm_config"]
        self.patch, self.latents = config["patch_size"], config["feat_dim"]

        def smaller(part):
            return dict(main, hidden_size=part["hidden_dim"], intermediate_size=part["ffn_dim"], num_attention_heads=part["num_heads"],
                        num_hidden_layers=part["num_layers"], kv_channels=part["kv_channels"])

        size, drawn = main["hidden_size"], config["dit_config"]["hidden_dim"]
        self.scale = main["scale_emb"] if main.get("use_mup") else 1.0
        self.base_lm = Transformer(main, words=main["vocab_size"])
        self.residual_lm = Transformer(dict(main, num_hidden_layers=config["residual_lm_num_layers"]), places=not config["residual_lm_no_rope"])
        self.feat_encoder = PieceReader(smaller(config["encoder_config"]), self.latents)
        self.feat_decoder = Flow(Drawer(smaller(config["dit_config"]), self.latents))
        self.fsq_layer = Rounded(size, config["scalar_quantization_latent_dim"], config["scalar_quantization_scale"])
        self.enc_to_lm_proj = nn.Linear(config["encoder_config"]["hidden_dim"], size)
        self.lm_to_dit_proj = nn.Linear(size, drawn)
        self.res_to_dit_proj = nn.Linear(size, drawn)
        self.fusion_concat_proj = nn.Linear(size * 2, size)
        self.stop_proj = nn.Linear(size, size)
        self.stop_head = nn.Linear(size, 2, bias=False)

    def say(self, tokens, sample, most, steps, cfg, stopped):
        # type: (List[int], Any, int, int, float, Callable[[], bool]) -> Tuple[Any, bool]
        """(the latents [steps, 4, 64] of the text said, whether it ended by itself). `sample`: the
        latents of the voice to say it in, or None. (None, False) when it was stopped."""
        device, kind = self.stop_proj.weight.device, self.stop_proj.weight.dtype
        words = list(tokens) + [AUDIO_START]
        heard = 0 if sample is None else sample.shape[0]
        if heard:
            words = [SAMPLE_START] + [0] * heard + [SAMPLE_END] + words
        x = self.base_lm.embed_tokens(torch.tensor([words], device=device)) * self.scale
        sounds, is_sound = torch.zeros_like(x), torch.zeros((1, len(words), 1), device=device, dtype=kind)
        if heard:
            x[:, 1:1 + heard] = sounds[:, 1:1 + heard] = self.enc_to_lm_proj(self.feat_encoder(sample.to(device, kind).unsqueeze(0)))
            is_sound[:, 1:1 + heard] = 1
        before = torch.zeros((1, self.patch, self.latents), device=device, dtype=kind)
        made = []  # type: List[Any]
        try:
            for model in (self.base_lm, self.residual_lm):
                model.remember(len(words) + most, device, kind)
            hidden = self.base_lm(x)
            hidden = self.fsq_layer(hidden) * is_sound + hidden * (1 - is_sound)
            detail = self.residual_lm(self.fusion_concat_proj(torch.cat((hidden, sounds), dim=-1)))[:, -1]
            hidden = hidden[:, -1]
            for step in range(most):
                if stopped():
                    return None, False
                before = self.feat_decoder(torch.cat((self.lm_to_dit_proj(hidden), self.res_to_dit_proj(detail)), dim=-1), before, steps, cfg)
                made.append(before)
                if step > 2 and int(self.stop_head(F.silu(self.stop_proj(hidden))).argmax(dim=-1)[0]) == 1:
                    return torch.cat(made), True
                sound = self.enc_to_lm_proj(self.feat_encoder(before.unsqueeze(1)))
                hidden = self.fsq_layer(self.base_lm(sound))
                detail = self.residual_lm(self.fusion_concat_proj(torch.cat((hidden, sound), dim=-1)))[:, -1]
                hidden = hidden[:, -1]
            return torch.cat(made), False
        finally:
            for model in (self.base_lm, self.residual_lm):
                model.forget()


# ------------------------------------------------------------ the codec (AudioVAE V2)

class Conv(nn.Conv1d):
    """A convolution that sees only what came before."""

    def __init__(self, *args, before=0, **kwargs):
        super().__init__(*args, **kwargs)
        self.before = before

    def forward(self, x):
        return super().forward(F.pad(x, (self.before, 0)))


class Grow(nn.ConvTranspose1d):
    def __init__(self, *args, after=0, **kwargs):
        super().__init__(*args, **kwargs)
        self.after = after

    def forward(self, x):
        return super().forward(x)[..., :-self.after]


def conv(*args, **kwargs):
    return weight_norm(Conv(*args, **kwargs))


class Snake(nn.Module):
    def __init__(self, channels):
        super().__init__()
        self.alpha = nn.Parameter(torch.ones(1, channels, 1))

    def forward(self, x):
        return x + (self.alpha + 1e-9).reciprocal() * torch.sin(self.alpha * x).pow(2)


class Residual(nn.Module):
    def __init__(self, size, spread, groups):
        super().__init__()
        self.block = nn.Sequential(Snake(size), conv(size, size, 7, dilation=spread, before=6 * spread, groups=groups),
                                   Snake(size), conv(size, size, 1))

    def forward(self, x):
        return x + self.block(x)


def _edge(stride):
    """What a step of `stride` takes from the side of the past."""
    return 2 * math.ceil(stride / 2) - stride % 2


class Shrink(nn.Module):
    def __init__(self, size, out, stride, groups):
        super().__init__()
        self.block = nn.Sequential(*([Residual(size, spread, groups) for spread in (1, 3, 9)]
                                     + [Snake(size), conv(size, out, 2 * stride, stride=stride, before=_edge(stride))]))

    def forward(self, x):
        return self.block(x)


class Encoder(nn.Module):
    def __init__(self, size, latents, strides):
        super().__init__()
        parts = [conv(1, size, 7, before=6)]  # type: List[nn.Module]
        for stride in strides:
            parts.append(Shrink(size, size * 2, stride, size))
            size *= 2
        self.block = nn.Sequential(*parts)
        self.fc_mu = conv(size, latents, 3, before=2)

    def forward(self, x):
        return self.fc_mu(self.block(x))


class Widen(nn.Module):
    def __init__(self, size, out, stride):
        super().__init__()
        self.block = nn.Sequential(*([Snake(size), weight_norm(Grow(size, out, 2 * stride, stride=stride, after=_edge(stride)))]
                                     + [Residual(out, spread, out) for spread in (1, 3, 9)]))

    def forward(self, x):
        return self.block(x)


class ForRate(nn.Module):
    def __init__(self, rates, size):
        super().__init__()
        self.scale_embed, self.bias_embed = nn.Embedding(rates, size), nn.Embedding(rates, size)

    def forward(self, x, rate):
        return x * self.scale_embed(rate).unsqueeze(-1) + self.bias_embed(rate).unsqueeze(-1)


class Decoder(nn.Module):
    def __init__(self, latents, size, strides, rates):
        super().__init__()
        parts = [conv(latents, latents, 7, before=6, groups=latents), conv(latents, size, 1)]  # type: List[nn.Module]
        told = [None, None]  # type: List[Optional[nn.Module]]
        for stride in strides:
            parts.append(Widen(size, size // 2, stride))
            told.append(ForRate(rates, size))
            size //= 2
        parts += [Snake(size), conv(size, 1, 7, before=6), nn.Tanh()]
        self.model = nn.ModuleList(parts)
        self.sr_cond_model = nn.ModuleList(told + [None] * 3)  # type: ignore[list-item]

    def forward(self, x, rate):
        for part, told in zip(self.model, self.sr_cond_model):
            x = part(told(x, rate) if told is not None else x)
        return x


class Codec(nn.Module):
    """Sound of 16 kHz to latents, latents to sound of 48 kHz."""

    def __init__(self, config):
        super().__init__()
        self.heard, self.rate, edges = config["sample_rate"], config["out_sample_rate"], config["sr_bin_boundaries"]
        self.encoder = Encoder(config["encoder_dim"], config["latent_dim"], config["encoder_rates"])
        self.decoder = Decoder(config["latent_dim"], config["decoder_dim"], config["decoder_rates"], len(edges) + 1)
        self.step = math.prod(config["encoder_rates"])
        self.place = sum(1 for edge in edges if edge < self.rate)

    def encode(self, sound):
        """[samples] at 16 kHz as latents [latents, steps]."""
        sound = F.pad(sound, (0, -sound.shape[-1] % self.step))
        return self.encoder(sound[None, None])[0]

    def decode(self, latents):
        """[latents, steps] as samples at 48 kHz."""
        return self.decoder(latents[None], torch.tensor([self.place], device=latents.device))[0, 0]


# ------------------------------------------------------------ the model as it is used

def listened(path, rate):
    # type: (str, int) -> Any
    """The sound of a file (a film's too), one channel at `rate`, SAMPLE_SECONDS of it at most.
    Needs PyAV, as write_sound does."""
    import av

    most, found, length = int(SAMPLE_SECONDS * rate), [], 0  # type: int, List[Any], int
    # The channels are mixed here: FFmpeg's own way of mixing them makes two alike ones louder.
    to = av.AudioResampler(format="fltp", rate=rate)
    with av.open(path) as opened:
        if not opened.streams.audio:
            raise RuntimeError("The voice sample has no sound.")
        for frame in itertools.chain(opened.decode(audio=0), [None]):  # None: what the resampler still holds
            for one in to.resample(frame):
                found.append(torch.from_numpy(one.to_ndarray()).mean(dim=0))
                length += found[-1].shape[0]
            if length >= most:
                break
    wave = torch.cat(found)[:most] if found else torch.zeros(0)
    if wave.shape[0] < rate or float(wave.abs().max()) < 1e-3:
        raise RuntimeError("The voice sample is too short or silent: it needs at least a second of speech.")
    return wave


def evened(wave, rate):
    # type: (Any, int) -> Any
    """A piece as loud as any other, without the silence around it. The model says one text at -10 dB
    and the next at -48, by the seed; and it may stay silent for seconds after the last word."""
    frame = max(1, rate // 50)
    count = wave.shape[0] // frame
    if not count:
        return wave
    levels = wave[:count * frame].view(count, frame).pow(2).mean(dim=1).sqrt()
    heard = levels > levels.max() * 0.1  # speech itself, without its pauses
    if float(levels.max()) < 1e-4:
        return wave
    # The quiet ends of words are kept: a hundredth of the loudest still counts, and a tenth of a second around it.
    kept, around = (levels > levels.max() * 0.01).nonzero(), 5
    wave = wave[max(0, int(kept[0]) - around) * frame:(int(kept[-1]) + 1 + around) * frame]
    gain = min(LOUD / float(levels[heard].pow(2).mean().sqrt()), RAISED, 0.95 / float(wave.abs().max()))
    wave = wave * gain
    edge = min(rate // 200, wave.shape[0] // 2)  # no click where a piece is cut
    if edge:
        ramp = torch.linspace(0, 1, edge)
        wave[:edge] *= ramp
        wave[-edge:] *= ramp.flip(0)
    return wave


class Speaker(nn.Module):
    """VoxCPM2 as one module, for the host to move between the memory of the card and the computer."""

    def __init__(self, folder, read):
        # type: (str, Callable[[str], Dict[str, Any]]) -> None
        super().__init__()
        from tokenizers import Tokenizer

        with open(os.path.join(folder, "config.json"), encoding="utf-8") as opened:
            config = json.load(opened)
        self.words = Tokenizer.from_file(os.path.join(folder, "tokenizer.json"))
        # Words of several Chinese characters are read character by character.
        self.joined = set(word for word in self.words.get_vocab() if len(word) >= 2 and all("一" <= one <= "鿿" for one in word))
        with torch.device("meta"):
            self.voice = Voice(config)
        self.voice.load_state_dict(read(os.path.join(folder, "model.safetensors")), strict=True, assign=True)
        self.codec = Codec(config["audio_vae_config"])
        sounds = read(os.path.join(folder, "audiovae.pth"))
        # Of the encoder only the mean is used; the edges of the rates come from the config.
        unused = ("encoder.fc_logvar.", "decoder.sr_bin_boundaries")
        self.codec.load_state_dict(dict((key, value) for key, value in sounds.items() if not key.startswith(unused)), strict=True)
        self.codec.float()
        self.eval()

    def tokens(self, text):
        # type: (str) -> List[int]
        found = []  # type: List[int]
        for word in self.words.encode(text, add_special_tokens=False).tokens:
            plain = word.replace("▁", "")
            found.extend(self.words.token_to_id(one) for one in (plain if plain in self.joined else [word]))
        return [one if one is not None else 0 for one in found]

    @property
    def rate(self):
        # type: () -> int
        return self.codec.rate

    def heard(self, wave):
        # type: (Any) -> Any
        """A sample (listened) as the latents its voice is taken from."""
        patch = self.codec.step * self.voice.patch
        wave = F.pad(wave, (0, -wave.shape[-1] % patch))
        latents = self.codec.encode(wave.to(self.voice.stop_proj.weight.device))
        return latents.T.reshape(-1, self.voice.patch, self.voice.latents)

    def say(self, text, voice, sample, seed, steps, cfg, stopped, said=lambda share: None):
        # type: (str, str, Any, int, int, float, Callable[[], bool], Callable[[float], None]) -> Optional[Dict[str, Any]]
        """{"wave": [1, samples], "unended": pieces that never ended by themselves} of the whole text;
        None when it was stopped. A voice not given by a sample is that of the first piece for the rest.
        `said` hears after each piece what share of the text is said."""
        torch.manual_seed(int(seed))
        waves, unended = [], 0  # type: List[Any], int
        parts = pieces(text)
        for index, (part, pause) in enumerate(parts):
            most = int(len(self.tokens(part)) * LONGEST + 10)
            latents = None
            for _ in range(TRIES):
                latents, ended = self.voice.say(self.tokens(told(voice, part)), sample, most, steps, cfg, stopped)
                if latents is None:
                    return None
                if ended:
                    break
            else:
                unended += 1
            if sample is None:
                sample = latents
            waves.append(evened(self.codec.decode(latents.float().flatten(0, 1).T).float().cpu(), self.rate))
            if index < len(parts) - 1:
                waves.append(torch.zeros(int(pause * self.rate)))
            said(sum(len(one) for one, _pause in parts[:index + 1]) / float(sum(len(one) for one, _pause in parts)))
        return {"wave": torch.cat(waves).unsqueeze(0), "unended": unended}
