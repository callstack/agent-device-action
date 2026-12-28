"""Check the CLI's simulator archive without unpacking it."""
import gzip
import plistlib
import sys
import tarfile


def valid(path):
    with gzip.open(path) as stream, tarfile.open(fileobj=stream, mode="r|") as archive:
        root = None
        info = None
        executables = set()
        for member in archive:
            parts = member.name.split("/")
            if root is None:
                root = parts[0]
            if (not root.endswith(".app") or parts[0] != root or ".." in parts
                    or not (member.isdir() or member.isfile())):
                return False
            if len(parts) != 2 or not member.isfile():
                continue
            if parts[1] == "Info.plist":
                if info is not None or member.size > 1024 * 1024:
                    return False
                info = plistlib.loads(archive.extractfile(member).read())
            elif member.mode & 0o111 and member.size:
                executables.add(parts[1])
        # Read the gzip trailer too, so a truncated download fails validation.
        while stream.read(1024 * 1024):
            pass
        return (info and info.get("CFBundlePackageType") == "APPL"
                and info.get("CFBundleIdentifier")
                and info.get("CFBundleSupportedPlatforms") == ["iPhoneSimulator"]
                and info.get("CFBundleExecutable") in executables)


sys.exit(0 if valid(sys.argv[1]) else 1)
