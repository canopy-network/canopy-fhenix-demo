"""Build the pinned Canopy node, its escrow plugin and the local transaction signer."""
from pathlib import Path
import subprocess

from demo import APP, ROOT

FORK = "https://github.com/andrewnguyen22/canopy.git"
REVISION = "ef4dd977b7444a7dfcf8f7cfda6bf5a936956b14"


def run(*args, cwd=ROOT):
    subprocess.run(args, cwd=cwd, check=True)


if __name__ == "__main__":
    ROOT.parent.mkdir(parents=True, exist_ok=True)
    if not (ROOT / ".git").is_dir():
        run("git", "clone", "--branch", "fhenix-escrow", "--single-branch",
            "--no-checkout", FORK, str(ROOT), cwd=APP)
    run("git", "checkout", "--detach", REVISION)
    run("make", "build/canopy", "GO_BIN_DIR=.")
    run("make", "build", cwd=ROOT / "plugin/go")
    run("go", "build", "-o", str(APP / "auction-sign"), "./cmd/auction-sign", cwd=ROOT / "plugin/go")
    print("Ready. Run npm run canopy here and npm run web in a second terminal.")
