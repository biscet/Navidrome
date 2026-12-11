"""Optional official MuQ-MuLan backend with immutable nested model artifacts."""
import json
from pathlib import Path

DEPENDENCIES = {
    "audio": ("OpenMuQ/MuQ-large-msd-iter", "0562a57814f6f8bbd9fdea0a25921a2fce1a841a"),
    "text": ("FacebookAI/xlm-roberta-base", "e73636d4f797dec63c3081bb6ed5c7b0bb3f2089"),
}


def load_muq(spec, cache, device):
    import torch
    from huggingface_hub import snapshot_download
    from muq import MuQMuLan
    from transformers import AutoTokenizer

    common = {"cache_dir": str(cache / "hub")}
    # HF/tqdm snapshot contexts mutate a global lock; concurrent calls race when
    # warm snapshots finish immediately. Serialize snapshots, not model tensors.
    main = Path(snapshot_download(spec["id"], revision=spec["revision"],
                                  allow_patterns=["config.json", "pytorch_model.bin"], **common))
    dependencies = {name: snapshot_download(model_id, revision=revision,
                                            allow_patterns=["*.json", "model.safetensors", "*.model"], **common)
                    for name, (model_id, revision) in DEPENDENCIES.items()}
    config = json.loads((main / "config.json").read_text())
    # Upstream's constructor otherwise follows mutable, unversioned model names.
    if config["audio_model"]["name"] != DEPENDENCIES["audio"][0] or config["text_model"]["name"] != "xlm-roberta-base":
        raise ValueError("Unexpected dependencies in pinned MuQ-MuLan config")
    config["audio_model"]["name"] = dependencies["audio"]
    config["text_model"]["name"] = dependencies["text"]
    model = MuQMuLan(config=config, hf_hub_cache_dir=str(cache / "hub"))
    # The pinned artifact is a torch.save ZIP. mmap avoids a second eagerly
    # allocated 2.65 GB checkpoint copy while copying into the resident model.
    state = torch.load(main / "pytorch_model.bin", map_location="cpu", weights_only=True, mmap=True)
    model.load_state_dict(state, strict=True)
    del state
    tokenizer = AutoTokenizer.from_pretrained(dependencies["text"], local_files_only=True)
    return tokenizer, model.eval().to(device=device, dtype=torch.float32)
