#!/bin/sh
# One-time setup in a dedicated Ubuntu Colima VM. No host file shares.
set -eu
command -v colima >/dev/null
if [ ! -f "$HOME/.colima/theseus-verify/colima.yaml" ]; then
    colima start theseus-verify --activate=false --ssh-config=false --cpu 4 --memory 10 --disk 120 --mount none --mount-type virtiofs --vz-rosetta --runtime docker --vm-type vz
else
    colima status -p theseus-verify >/dev/null 2>&1 || colima start theseus-verify --activate=false --ssh-config=false --save-config=false
fi
colima ssh -p theseus-verify -- sudo sh -s <<'GUEST'
set -eu
if [ ! -e /etc/resolv.conf ] && [ "$(readlink /etc/resolv.conf)" = "../run/systemd/resolve/stub-resolv.conf" ]; then
    dns=$(sed -n 's/^DNS=//p' /run/systemd/netif/leases/* | cut -d' ' -f1 |head -1)
    test -n "$dns"
    mkdir -p /run/systemd/resolve
    printf 'nameserver %s\n' "$dns" >/run/systemd/resolve/stub-resolv.conf
fi
if ! command -v criu >/dev/null; then
    export DEBIAN_FRONTEND=noninteractive
    apt-get -o DPkg::Lock::Timeout=120 update
    apt-get -o DPkg::Lock::Timeout=120 install -y --no-install-recommends build-essential git pkg-config libprotobuf-dev libprotobuf-c-dev protobuf-c-compiler protobuf-compiler python3-protobuf libnl-3-dev libnl-route-3-dev libcap-dev libaio-dev libbsd-dev libnet1-dev libgnutls28-dev libnftables-dev libseccomp-dev libselinux-dev libbpf-dev uuid-dev iproute2 curl
    build=$(mktemp -d)
    cd "$build"
    curl -fLSs https://codeload.github.com/checkpoint-restore/criu/tar.gz/refs/tags/v4.2 -o criu.tar.gz
    tar -xzf criu.tar.gz --strip-components=1
    make -j3 criu
    install -m755 criu/criu /usr/local/bin/criu
fi
criu check
docker image inspect python:3.12-slim >/dev/null 2>&1 || docker pull python:3.12-slim
GUEST
