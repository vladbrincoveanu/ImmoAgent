#!/usr/bin/env bash
# Install an already reviewed release. Leaves all production workers stopped.
set -euo pipefail
export PATH=/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
umask 022
[[ $EUID == 0 ]] || { echo 'Run as VPS administrator.' >&2; exit 1; }
stage=$(cd "$(dirname "$0")/../.." && pwd -P)
[[ -f "$stage/BASE_REVISION" && ! -d "$stage/.git" ]] || { echo 'Use a staged release.' >&2; exit 1; }
if [[ -f /etc/immoagent/live ]] || systemctl is-active --quiet immoagent.target; then
    echo 'Stop the previous release before installing.' >&2
    exit 1
fi
command -v uv >/dev/null
command -v node >/dev/null
if ! id immoagent >/dev/null 2>&1; then
    useradd --system --user-group --home-dir /var/lib/immoagent --no-create-home --shell /usr/sbin/nologin immoagent
fi
test "$(id -gn immoagent)" = immoagent
test "$(id -u immoagent)" != 0
test "$(getent passwd immoagent | cut -d: -f6,7)" = /var/lib/immoagent:/usr/sbin/nologin
install -d -m 0700 /etc/immoagent
install -d -o immoagent -g immoagent -m 0700 /var/lib/immoagent /var/lib/immoagent/log
install -d -m 0755 /opt/immoagent/releases
release=$(mktemp -d /opt/immoagent/releases/XXXXXXXXXX)
cp -R --no-preserve=ownership "$stage"/{BASE_REVISION,Project,dashboard,deploy} "$release/"
cd "$release"
if find . ! -type d ! -type f -print -quit | grep -q .; then
    echo 'Unexpected non-regular file in release.' >&2
    exit 1
fi
chmod -R u=rwX,go=rX "$release"
export UV_NO_CONFIG=1 UV_PYTHON_INSTALL_DIR=/opt/immoagent/python
uv python install 3.11 --no-bin
uv venv --managed-python --python 3.11 venv
uv pip install --python venv/bin/python --only-binary=:all: -r Project/requirements.txt
uv pip check --python venv/bin/python
# Run application code with the service identity even during the smoke test.
(cd /var/lib/immoagent && runuser -u immoagent -- "$release/venv/bin/python" -I -B -u "$release/deploy/vps/job.py" offline)
ln -sT "$release" /opt/immoagent/next
mv -Tf /opt/immoagent/{next,current}
python3 -I -B deploy/vps/units.py units
systemd-analyze verify units/immoagent*
install -m 0644 units/immoagent* /etc/systemd/system/
systemctl daemon-reload
printf 'Installed %s, inactive. Run the preflight before switching schedulers.\n' "$release"
