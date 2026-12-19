"""Read one serial-verified terminal using the separately installed Python reader."""

import contextlib
import hashlib
import io
import json
import pathlib
import socket
import sys
import tempfile
import urllib.request


# Only import the two reviewed sources at upstream revision 700d6d3.
SOURCES = {
    "reader_client.py": "e6db9344bbea850e7b1525e3e8df4ac6fe40e1aa39e763db00a59be144987c72",
    "reader_crypto.py": "83e497ac561a7f8ec66f832fcef798277cd54845cbe7ca0f442bfea489763e09",
}


def install_reader(directory):
    base = "https://raw.githubusercontent.com/mohnori/zkteco-native-reader/700d6d383cacbe71c11280e5d0d46dcb6bb58cf7/"
    directory.mkdir(parents=True, exist_ok=True)
    for filename, digest in SOURCES.items():
        target = directory / filename
        if target.exists():
            continue
        try:
            with urllib.request.urlopen(base + filename, timeout=12) as response:
                source = response.read(100_000).replace(b"\r\n", b"\n")
        except OSError as error:
            raise ValueError("Reader download failed. Check internet access to raw.githubusercontent.com and reconnect.") from error
        if hashlib.sha256(source).hexdigest() != digest:
            raise ValueError("Reader download verification failed. No unverified code was installed.")
        with tempfile.TemporaryDirectory(dir=directory) as staging:
            tmp = pathlib.Path(staging) / filename
            tmp.write_bytes(source)
            tmp.replace(target)


def load_reader(directory, workspace):
    for filename, digest in SOURCES.items():
        source = (directory / filename).read_bytes().replace(b"\r\n", b"\n")
        if hashlib.sha256(source).hexdigest() != digest:
            raise ValueError("Unexpected ZKTeco reader version. See the setup guide.")
        (workspace / filename).write_bytes(source)
    sys.path.insert(0, str(workspace))
    from reader_client import Reader
    return Reader


def read_device(options, reader_class, workspace):
    host, port, serial = options["ip"], options["port"], options["serial"]
    with socket.create_connection((host, port), timeout=8) as connection:
        reader = reader_class(connection, host, serial, workspace)
        try:
            reader.connect(options["commKey"])  # Also verifies the serial.
            if not options["download"]:
                return []
            reader.attendance()
        finally:
            reader.close()

    # The standalone reader writes a JSON export and a raw transfer. Both stay
    # inside the private temporary directory and are discarded after this call.
    export, = (workspace / host).glob("*.json")
    result = json.loads(export.read_text(encoding="utf-8"))
    meta = result["metadata"]
    rows = result["attendance"]
    if meta["serial"] != serial or meta["reader_ip"] != host or meta["records"] != len(rows):
        raise ValueError("The attendance export does not match the selected device.")
    return rows


def main():
    if sys.argv[1:] == ["--test-install"]:
        with tempfile.TemporaryDirectory() as temp:
            root = pathlib.Path(temp)
            install_reader(root / "download")
            load_reader(root / "download", root)
            print("Verified reader loaded")
        return
    if sys.argv[1:] == ["--self-test"]:
        # Keep the optional reader's dependencies in the frozen runtime.
        import argparse, datetime, getpass, hmac, ipaddress, struct, zlib
        from cryptography.hazmat.primitives import serialization
        from cryptography.hazmat.primitives.asymmetric import padding, rsa
        from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
        print("Reader runtime ready")
        return
    options = json.load(sys.stdin)
    try:
        directory = pathlib.Path(sys.argv[1])
        if options.get("install"):
            install_reader(directory)
        with tempfile.TemporaryDirectory(prefix="nexo-reader-") as temp:
            workspace = pathlib.Path(temp)
            with contextlib.redirect_stdout(io.StringIO()):
                reader = load_reader(directory, workspace)
                rows = read_device(options, reader, workspace)
        print(json.dumps({"rows": rows}))
    except FileNotFoundError:
        print(json.dumps({"error": "Install the optional ZKTeco reader for serial verification. See README."}))
    except ImportError:
        print(json.dumps({"error": "Install the Python cryptography package for the ZKTeco reader."}))
    except socket.timeout:
        print(json.dumps({"error": "Terminal timed out. Check the current Wi-Fi IP, port and network from this PC."}))
    except (OSError, RuntimeError, ValueError) as error:
        print(json.dumps({"error": str(error)}))


if __name__ == "__main__":
    main()
