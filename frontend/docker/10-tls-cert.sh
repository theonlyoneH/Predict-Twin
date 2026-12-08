#!/bin/sh
# Make a self-signed TLS certificate on first start if none is mounted (/etc/nginx/certs is a volume).
# TLS_HOSTS: extra names / addresses for the certificate, comma separated (e.g. "plant-pc,192.168.1.20").
set -eu
dir=/etc/nginx/certs
if [ -s "$dir/tls.crt" ] && [ -s "$dir/tls.key" ]; then
  echo "tls: using $dir/tls.crt"
  exit 0
fi
mkdir -p "$dir"
san="DNS:localhost,IP:127.0.0.1"
for h in $(echo "${TLS_HOSTS:-}" | tr ',' ' '); do
  case "$h" in
    *[!0-9.]*) san="$san,DNS:$h" ;;
    *) san="$san,IP:$h" ;;
  esac
done
openssl req -x509 -newkey rsa:2048 -nodes -days 825 -sha256 \
  -subj "/CN=Predict-Twin (self-signed)" -addext "subjectAltName=$san" \
  -keyout "$dir/tls.key" -out "$dir/tls.crt" 2>/dev/null
chmod 600 "$dir/tls.key"
echo "tls: made a self-signed certificate for $san (browsers will ask you to accept it once)"
