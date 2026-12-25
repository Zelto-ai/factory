#!/bin/sh
# Embedded by factory install-service. Stdin is the trusted release executable.
set -eu
[ "$(id -u)" = 0 ] || { echo 'Run install-service as root from a trusted release.' >&2; exit 1; }
[ -d /run/systemd/system ] || { echo 'Requires Linux with systemd.' >&2; exit 1; }
home=/var/lib/zelto-factory
units=/etc/systemd/system
systemd-sysusers --inline 'u zelto-factory - "Factory server" /var/lib/zelto-factory' </dev/null
if [ ! -d "$home" ]; then
    install -d -o zelto-factory -g zelto-factory -m 0700 "$home"
fi

# Only the service account touches its writable installation and project.
# Re-running setup never replaces a different release or an existing project.
# shellcheck disable=SC2016
runuser -u zelto-factory -- /bin/sh -ec '
    umask 077
    cd /var/lib/zelto-factory
    mkdir -p bin project
    if [ -e bin/factory ]; then
        cmp -s - bin/factory || { echo "Different release installed. Update Factory first." >&2; exit 1; }
    else
        temp=$(mktemp bin/.install.XXXXXXXX)
        cat > "$temp"
        chmod 0700 "$temp"
        mv "$temp" bin/factory
    fi
    chmod 0700 bin bin/factory
    cd project
    if [ ! -e factory.yaml ]; then
        ../bin/factory init
    fi
' setup "$1"

write_config() {
    temp=$(mktemp "$units/.factory.XXXXXXXX")
    printf '%s' "$2" > "$temp"
    chmod 0644 "$temp"
    mv -f "$temp" "$units/$1"
}
if [ ! -e "$units/zelto-factory.service" ]; then
    write_config zelto-factory.service "$2"
fi
if [ "$1" = yes ]; then
    if [ -f "$units/zelto-factory-watchdog.service" ]; then
        systemctl disable --now zelto-factory-watchdog.service
    fi
    install -d -m 0755 "$units/zelto-factory.service.d"
    write_config zelto-factory.service.d/50-watchdog.conf "$3"
fi
systemctl daemon-reload
systemctl enable zelto-factory.service
if [ "$1" = yes ]; then
    # PID 1 only supplies the watchdog environment on a fresh start.
    systemctl restart zelto-factory.service
else
    systemctl start zelto-factory.service
fi
