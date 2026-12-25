"""Stands for soundfile: no file is read or written by an engine, sounds are handed to it."""


def read(*_, **__):
    raise RuntimeError("The engine reads no files.")


write = read
