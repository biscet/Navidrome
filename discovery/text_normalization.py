"""Local Russian translation with fixed public weights, no cloud inference."""
import re
import logging
import unicodedata
from collections import OrderedDict

TRANSLATOR = {
    "id": "Helsinki-NLP/opus-mt-ru-en",
    "revision": "fbd6dc73284f95536648512cc21d57f19191961a",
    "sourceLanguage": "ru", "targetLanguage": "en", "license": "CC-BY-4.0",
}
RUSSIAN = re.compile(r"[А-Яа-яЁё]")


def text_language(text):
    """Validate scripts. Latin text is treated as English, not language-detected."""
    for character in text:
        if character.isalpha() and not (RUSSIAN.fullmatch(character)
                                        or "LATIN" in unicodedata.name(character, "")):
            return "unsupported"
    return "ru" if RUSSIAN.search(text) else "en"


def clean_text(text):
    return " ".join(unicodedata.normalize("NFC", text).split())


def checked_inputs(tokenizer, text, limit, error_type):
    inputs = tokenizer([text], return_tensors="pt", padding=True, truncation=False)
    count = int(inputs["input_ids"].shape[-1])
    if count > limit:
        raise error_type("text_too_long", f"Text contains {count} tokens; maximum is {limit}. Shorten the description.", 422)
    return inputs, count


class LocalTranslator:
    def __init__(self, cache, device, error_type, mark):
        self.cache, self.device, self.error_type, self.mark = cache, device, error_type, mark
        self.loaded = None
        self._cache = OrderedDict()

    def load(self):
        if self.loaded is not None:
            return self.loaded
        self.mark("loading")
        try:
            from transformers import MarianTokenizer, MarianMTModel
            import torch
            kwargs = {"revision": TRANSLATOR["revision"], "cache_dir": str(self.cache / "hub")}
            tokenizer = MarianTokenizer.from_pretrained(TRANSLATOR["id"], **kwargs)
            model = MarianMTModel.from_pretrained(TRANSLATOR["id"], **kwargs)
            self.loaded = tokenizer, model.eval().to(device=self.device, dtype=torch.float32)
            self.mark("ready")
            return self.loaded
        except Exception as exc:
            self.mark("error")
            logging.getLogger("navidrome-discovery").exception("translator_load_failed")
            raise self.error_type("translation_unavailable", "Local Russian translation could not be loaded. Try an English description or check the worker log.", 503) from exc

    def normalize(self, original):
        text = clean_text(original)
        language = text_language(text)
        info = {**TRANSLATOR, "modelId": TRANSLATOR["id"], "sourceLanguage": language, "applied": language == "ru"}
        if language == "unsupported":
            raise self.error_type("unsupported_language", "Only Russian and English descriptions are supported.", 422)
        if language == "en":
            return text, info
        if text in self._cache:
            self._cache.move_to_end(text)
            return self._cache[text], info
        import torch
        tokenizer, model = self.load()
        inputs, _ = checked_inputs(tokenizer, text, 512, self.error_type)
        inputs = {key: value.to(self.device) for key, value in inputs.items()}
        with torch.inference_mode():
            generated = model.generate(**inputs, max_new_tokens=256, num_beams=4,
                                       do_sample=False, early_stopping=True)
        ids = generated[0].tolist()
        if tokenizer.eos_token_id not in ids[1:]:
            raise self.error_type("translation_incomplete", "Local translation exceeded its output limit. Shorten the description.", 422)
        normalized = clean_text(tokenizer.decode(ids, skip_special_tokens=True))
        if not normalized or text_language(normalized) != "en":
            raise self.error_type("translation_failed", "The Russian description could not be translated completely. Try an English description.", 422)
        self._cache[text] = normalized
        if len(self._cache) > 128:
            self._cache.popitem(last=False)
        return normalized, info
