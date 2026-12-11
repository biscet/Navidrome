"""Bounded signal descriptors; scores are evidence strength, never probabilities."""
import math


def estimate_tempo(segments, sample_rate):
    import numpy as np
    from scipy.signal import find_peaks, resample_poly, stft, fftconvolve

    estimates = []
    for audio in segments:
        if len(audio) / sample_rate < 4:
            continue
        divisor = math.gcd(sample_rate, 8000)
        wave = resample_poly(audio, 8000 // divisor, sample_rate // divisor)
        _, _, spectrum = stft(wave, fs=8000, nperseg=512, noverlap=432,
                              boundary=None, padded=False)
        envelope = np.maximum(np.diff(np.abs(spectrum), axis=1), 0).mean(axis=0)
        if envelope.size < 300 or float(envelope.max()) < 1e-7:
            continue
        peaks, _ = find_peaks(envelope, distance=16,
                             prominence=max(float(envelope.std()), 1e-7))
        if len(peaks) < 4:
            continue
        onset = np.maximum(envelope - np.median(envelope), 0)
        corr = fftconvolve(onset, onset[::-1], mode="full")[len(onset) - 1:]
        if corr[0] <= 1e-12:
            continue
        # 100 Hz onset envelope; report pulse periodicity between 40 and 240 BPM.
        low, high = 25, min(150, len(corr) - 1)
        candidates, _ = find_peaks(corr[low - 1:high + 2])
        candidates = candidates + low - 1
        candidates = candidates[(candidates >= low) & (candidates <= high)]
        if not len(candidates):
            continue
        lag = int(max(candidates, key=lambda index: corr[index]))
        strength = float(np.clip(corr[lag] / corr[0], 0, 1))
        if strength >= .15:
            estimates.append((6000 / lag, strength))
    if not estimates:
        return {"tempoBpm": None, "tempoConfidence": 0.0,
                "tempoMethod": "spectral-flux-autocorrelation-v1",
                "tempoConfidenceMeaning": "onset periodicity and segment agreement; not probability"}
    bpms = np.array([value for value, _ in estimates])
    weights = np.array([weight for _, weight in estimates])
    order = np.argsort(bpms)
    median = float(bpms[order][np.searchsorted(np.cumsum(weights[order]), weights.sum() / 2)])
    agreement = float(weights[np.abs(np.log2(bpms / median)) < .08].sum() / weights.sum())
    return {"tempoBpm": round(median, 1),
            "tempoConfidence": round(float(weights.mean()) * agreement, 4),
            "tempoMethod": "spectral-flux-autocorrelation-v1",
            "tempoConfidenceMeaning": "onset periodicity and segment agreement; not probability"}
