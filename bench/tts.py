"""Text-to-speech adapters (sherpa-onnx Kokoro and Piper) timed to the first audio chunk."""

import time
from collections.abc import Callable
from pathlib import Path
from typing import Protocol

import numpy as np

from bench.stt import MODELS, ModelMissing

MAX_TTS_FIRST_AUDIO_P50_S = 0.5
MEASUREMENT = (
    "time to first callback; engine is non-streaming, so this equals full-sentence synthesis "
    "(includes phonemisation for piper)"
)
WARMUP_SENTENCE = "Warming up the voice."
KOKORO_SPEAKER_ID = 1  # same voice as scripts/make_fixture.py


class TtsEngine(Protocol):
    name: str

    def installed(self) -> bool: ...

    def load(self) -> None: ...

    def first_audio_s(self, sentence: str) -> float: ...


class SherpaTts:
    def __init__(self, name: str, directory: str, required: tuple[str, ...],
                 build: Callable[[Path], object], sid: int = 0, gain: float = 1.0):
        self.name = name
        self.dir = MODELS / directory
        self.required = required
        self._build = build
        self.sid = sid
        self.gain = gain
        self.device = "cpu"
        self._tts = None

    def installed(self) -> bool:
        return all((self.dir / filename).exists() for filename in self.required)

    def load(self) -> None:
        if not self.dir.is_dir():
            raise ModelMissing(self.dir)
        for filename in self.required:
            if not (self.dir / filename).exists():
                raise ModelMissing(self.dir / filename)
        self._tts = self._build(self.dir)
        self._generate(WARMUP_SENTENCE)  # untimed warm-up

    def _run(self, sentence: str):
        """Generate once; returns (seconds to first callback, generated audio)."""
        """Seconds from the call to the first callback.

        The offline engines call back only after the whole sentence is synthesised, so this
        equals full-sentence synthesis time. The callback still returns 1 (keep going): stopping
        early would change nothing for these engines.
        """
        first: list[float] = []
        start = time.perf_counter()

        def on_chunk(samples, progress) -> int:
            if not first:
                first.append(time.perf_counter() - start)
            return 1

        audio = self._tts.generate(sentence, sid=self.sid, speed=1.0, callback=on_chunk)
        if not first:
            raise RuntimeError(f"no audio produced for {sentence!r}")
        return first[0], audio

    def _generate(self, sentence: str) -> float:
        return self._run(sentence)[0]

    def first_audio_s(self, sentence: str) -> float:
        return self._generate(sentence)

    def synth(self, text: str) -> tuple[np.ndarray, int]:
        """The whole utterance as float32 samples and its sample rate."""
        audio = self._run(text)[1]
        return np.asarray(audio.samples, dtype=np.float32) * self.gain, int(audio.sample_rate)


def _kokoro(d: Path):
    import sherpa_onnx

    return sherpa_onnx.OfflineTts(sherpa_onnx.OfflineTtsConfig(
        model=sherpa_onnx.OfflineTtsModelConfig(
            kokoro=sherpa_onnx.OfflineTtsKokoroModelConfig(
                model=str(d / "model.int8.onnx"), voices=str(d / "voices.bin"),
                tokens=str(d / "tokens.txt"), data_dir=str(d / "espeak-ng-data"),
                dict_dir=str(d / "dict"), lexicon=str(d / "lexicon-us-en.txt"), lang="en-us",
            ),
            num_threads=4, provider="cpu",
        )))


def _piper(name: str, voice: str, gain: float = 1.0) -> Callable[[], TtsEngine]:
    model = f"{voice}.onnx"

    def build(d: Path):
        import sherpa_onnx

        return sherpa_onnx.OfflineTts(sherpa_onnx.OfflineTtsConfig(
            model=sherpa_onnx.OfflineTtsModelConfig(
                vits=sherpa_onnx.OfflineTtsVitsModelConfig(
                    model=str(d / model), tokens=str(d / "tokens.txt"),
                    data_dir=str(d / "espeak-ng-data"),  # sherpa-onnx 1.13.x phonemises with its own copy
                ),
                num_threads=4, provider="cpu",
            )))

    return lambda: SherpaTts(name, f"vits-piper-{voice}", (model, "tokens.txt", "espeak-ng-data"), build, gain=gain)


TTS_ENGINES: dict[str, Callable[[], TtsEngine]] = {
    "kokoro": lambda: SherpaTts(
        "kokoro", "kokoro-int8-multi-lang-v1_0",
        ("model.int8.onnx", "voices.bin", "tokens.txt", "espeak-ng-data", "dict", "lexicon-us-en.txt"),
        _kokoro, sid=KOKORO_SPEAKER_ID),
    # The default. Its recordings are in the public domain. The gain makes it as loud as lessac was.
    "piper-kristin": _piper("piper-kristin", "en_US-kristin-medium", gain=1.4),
    # lessac, the default up to 0.7.0: its recordings are for research only, so nothing downloads it any more. Computers
    # that have it need it until `talkative setup` has got the other one.
    "piper-medium": _piper("piper-medium", "en_US-lessac-medium"),
}


def installed() -> list[str]:
    """The voices that `load()` finds here."""
    return [name for name, make in TTS_ENGINES.items() if make().installed()]
