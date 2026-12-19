"""Read one serial-verified terminal using the separately installed Python reader."""

import contextlib
import hashlib
import io
import json
import pathlib
import socket
import sys
import tempfile


# Only import the two reviewed sources at upstream revision 700d6d3.
SOURCES = {
    "reader_client.py": "e6db9344bbea850e7b1525e3e8df4ac6fe40e1aa39e763db00a59be144987c72",
    "reader_crypto.py": "83e497ac561a7f8ec66f832fcef798277cd54845cbe7ca0f442bfea489763e09",
}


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
    options = json.load(sys.stdin)
    try:
        with tempfile.TemporaryDirectory(prefix="nexo-reader-") as temp:
            workspace = pathlib.Path(temp)
            with contextlib.redirect_stdout(io.StringIO()):
                reader = load_reader(pathlib.Path(sys.argv[1]), workspace)
                rows = read_device(options, reader, workspace)
        print(json.dumps({"rows": rows}))
    except FileNotFoundError:
        print(json.dumps({"error": "Install the optional ZKTeco reader for serial verification. See README."}))
    except ImportError:
        print(json.dumps({"error": "Install the Python cryptography package for the ZKTeco reader."}))
    except (OSError, RuntimeError, ValueError) as error:
        print(json.dumps({"error": str(error)}))


if __name__ == "__main__":
    main()
