from types import SimpleNamespace

import numpy as np
import pytest

from bench.tts import MAX_TTS_FIRST_AUDIO_P50_S, TTS_ENGINES
from bench.stt import ModelMissing


def test_bar_value():
    assert MAX_TTS_FIRST_AUDIO_P50_S == 0.5
    assert set(TTS_ENGINES) == {"kokoro", "piper-kristin", "piper-medium"}


def test_a_piper_voice_is_its_own_files_and_as_loud_as_it_says():
    kristin, lessac = TTS_ENGINES["piper-kristin"](), TTS_ENGINES["piper-medium"]()
    assert kristin.dir.name == "vits-piper-en_US-kristin-medium"
    assert kristin.required == ("en_US-kristin-medium.onnx", "tokens.txt", "espeak-ng-data")
    assert lessac.required[0] == "en_US-lessac-medium.onnx"
    kristin._run = lessac._run = lambda text: (0.0, SimpleNamespace(samples=[0.5, -0.25], sample_rate=22050))
    assert np.allclose(kristin.synth("x")[0], [0.7, -0.35]) and kristin.synth("x")[1] == 22050
    assert np.allclose(lessac.synth("x")[0], [0.5, -0.25])


@pytest.fixture(params=sorted(TTS_ENGINES))
def tts_engine(request):
    eng = TTS_ENGINES[request.param]()
    try:
        eng.load()
    except (ModelMissing, OSError) as exc:
        pytest.skip(f"{request.param} unavailable: {exc}")
    return eng


def test_tts_first_audio_positive(tts_engine):
    assert 0 < tts_engine.first_audio_s("Short first sentence.") < 30
