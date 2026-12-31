"""Films and sounds as they are opened to be read: only as the kinds of file that hold what they show.
A list of other files is not one of them.
The same list as FROM_OUTSIDE of app/server/src/film.rs."""
import functools

KINDS = (
    "aac,ac3,ac4,aea,aiff,alaw,amr,amrnb,amrwb,ape,apng,asf,ast,au,av1,avi,avs2,avs3,bink,binka,"
    "bmp_pipe,caf,cavsvideo,cdg,cine,dds_pipe,dhav,dirac,dnxhd,dsf,dts,dtshd,dv,eac3,evc,exr_pipe,"
    "flac,flic,flv,g722,g726,gif,gif_pipe,gsm,gxf,h261,h263,h264,hdr_pipe,hevc,iamf,iff,ivf,j2k_pipe,"
    "jpeg_pipe,jpegls_pipe,jpegxl_anim,jpegxl_pipe,kux,lc3,libgme,libopenmpt,live_flv,loas,m4v,"
    "matroska,mjpeg,mjpeg_2000,mlp,mov,mp3,mpc,mpc8,mpeg,mpegts,mpegvideo,mulaw,mxf,nsv,nut,nuv,obu,"
    "ogg,oma,osq,pam_pipe,pgm_pipe,png_pipe,ppm_pipe,psd_pipe,qcp,qoa,qoi_pipe,rm,roq,sbc,shn,smk,"
    "sol,sox,spdif,svs,swf,tak,tiff_pipe,truehd,tta,vc1,vc1test,vivo,voc,vqf,vvc,w64,wav,webp_anim,"
    "webp_pipe,wsaud,wtv,wv,xa,xwma,yuv4mpegpipe"
)


def opened(path):
    """av.open of a film or a sound to be read."""
    import av

    return av.open(path, container_options={"format_whitelist": KINDS})


def guard():
    # type: () -> None
    """The same for what ComfyUI's own code opens: files and bytes to be read. An address on the web,
    a file to be written and one whose kind the caller names stay as they are."""
    import av

    if getattr(av.open, "only_kinds", False):
        return
    usual = av.open

    @functools.wraps(usual)
    def open_file(file, mode=None, format=None, *others, **more):
        reads = mode in (None, "r") and getattr(file, "mode", "rb") != "wb"
        if reads and format is None and len(others) < 2 and not (isinstance(file, str) and "://" in file):
            more["container_options"] = dict({"format_whitelist": KINDS}, **(more.get("container_options") or {}))
        return usual(file, mode, format, *others, **more)

    open_file.only_kinds = True  # type: ignore[attr-defined]
    av.open = open_file
