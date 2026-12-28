"""Check the real evaluation prompts and cache split without a model call."""
import hashlib
from pathlib import Path
import runpy

evaluator = runpy.run_path(str(Path(__file__).resolve().parents[1] / "scripts/eval-quality.py"))
protocol = evaluator["protocol"]
for split in ("dev", "test"):
    rewrite = protocol(split, "R")
    old = protocol(split, "F", legacy=True)
    current = protocol(split, "F")
    assert rewrite == protocol(split, "R", legacy=True)
    assert rewrite[0] == old[0] == split and rewrite[2] == old[2]
    assert current[0] == split + "-settled"
    assert evaluator["SETTLED_RULE"] in current[1] and evaluator["SETTLED_RULE"] in current[2]
    assert evaluator["LEGACY_RULE"] not in current[2]
    # Frozen protocol at 88f3f7b, including the unchanged R instructions.
    inputs = "\n".join((evaluator["MODEL"], evaluator["ENV"], rewrite[1], old[1], old[2]))
    assert hashlib.sha256(inputs.encode()).hexdigest() == "78120b10921eff81d5e327a252d3157a35b869dbd8b72a6d3d070ffeda53cd69"
print("R cache compatibility, legacy protocol and separate settled F generation/judging verified.")
