#!/usr/bin/env sh
# Installe Dissonance comme service sur un serveur Linux (Debian, Ubuntu, Fedora, Arch… avec systemd).
#
#   Avec un nom de domaine (certificat Let's Encrypt automatique, ports 80 et 443 ouverts sur Internet) :
#     sudo sh installer-linux.sh ./dissonance-linux-amd64 --domaine chat.exemple.fr --email vous@exemple.fr
#
#   Sans nom de domaine (réseau local, ou adresse IP) : certificat auto-signé ; le navigateur affiche
#   un avertissement la première fois (« Paramètres avancés → Continuer vers le site »).
#     sudo sh installer-linux.sh ./dissonance-linux-amd64 --ip 192.168.1.20
#
# HTTPS est obligatoire : sans lui, le navigateur bloque le chiffrement (erreur « crypto.subtle is
# undefined » à la connexion), le micro, la caméra et les notifications.
#
# Le script peut être relancé pour mettre à jour le programme : la configuration et les données
# (/etc/dissonance, /var/lib/dissonance) sont conservées.
set -eu

die() { echo "Erreur : $*" >&2; exit 1; }
[ "$(id -u)" = 0 ] || die "lancez ce script avec sudo"
command -v systemctl >/dev/null || die "systemd est nécessaire"

BIN=${1:-}
[ -n "$BIN" ] && [ -f "$BIN" ] || die "indiquez le programme, ex. : sudo sh $0 ./dissonance-linux-amd64 --ip 192.168.1.20"
shift
DOMAIN= EMAIL= IP= PORT=443
while [ $# -gt 0 ]; do
  case "$1" in
    --domaine|--domain) DOMAIN=${2:?}; shift 2 ;;
    --email) EMAIL=${2:?}; shift 2 ;;
    --ip) IP=${2:?}; shift 2 ;;
    --port) PORT=${2:?}; shift 2 ;;
    *) die "option inconnue : $1" ;;
  esac
done
if [ -z "$DOMAIN" ] && [ -z "$IP" ]; then
  IP=$(hostname -I 2>/dev/null | awk '{print $1}')
  [ -n "$IP" ] || die "indiquez --domaine chat.exemple.fr ou --ip <adresse du serveur>"
  echo "Pas de domaine indiqué : adresse du serveur $IP (certificat auto-signé)"
fi
[ -z "$DOMAIN" ] || [ -n "$EMAIL" ] || die "--email est nécessaire avec --domaine (Let's Encrypt)"

ETC=/etc/dissonance
DATA=/var/lib/dissonance
INI=$ETC/dissonance.ini

echo "→ programme : /usr/local/bin/dissonance"
systemctl stop dissonance 2>/dev/null || true
install -m 0755 "$BIN" /usr/local/bin/dissonance

echo "→ compte système « dissonance », dossiers $ETC et $DATA"
id dissonance >/dev/null 2>&1 || useradd --system --home-dir "$DATA" --shell /usr/sbin/nologin dissonance 2>/dev/null \
  || useradd --system --home-dir "$DATA" --shell /sbin/nologin dissonance
mkdir -p "$ETC" "$DATA"
chown dissonance:dissonance "$DATA"
chmod 0750 "$DATA"

if [ -n "$DOMAIN" ]; then
  HOST=$DOMAIN
else
  HOST=$IP
fi
URL="https://$HOST"
[ "$PORT" = 443 ] || URL="$URL:$PORT"

if [ -f "$INI" ]; then
  echo "→ $INI existe déjà : conservé"
else
  echo "→ configuration $INI"
  /usr/local/bin/dissonance exemple-config > "$INI.exemple" 2>/dev/null || true
  {
    echo "# Dissonance — créé par installer-linux.sh. Toutes les options : $INI.exemple"
    echo "domain = $HOST"
    echo "listen = :$PORT"
    echo "public-url = $URL"
    echo "db = sqlite:$DATA/dissonance.db"
    echo "upload-dir = $DATA/uploads"
    if [ -n "$DOMAIN" ]; then
      echo "acme = oui"
      echo "acme-email = $EMAIL"
    else
      echo "cert = $ETC/cert.pem"
      echo "key = $ETC/key.pem"
    fi
  } > "$INI"
fi

if [ -z "$DOMAIN" ] && [ ! -f "$ETC/cert.pem" ]; then
  command -v openssl >/dev/null || die "openssl est nécessaire (apt install openssl)"
  echo "→ certificat auto-signé pour $HOST (10 ans)"
  case "$HOST" in
    *[!0-9.]*) SAN="DNS:$HOST" ;;
    *) SAN="IP:$HOST" ;;
  esac
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 3650 \
    -subj "/CN=$HOST" -addext "subjectAltName=$SAN,DNS:localhost" \
    -keyout "$ETC/key.pem" -out "$ETC/cert.pem" 2>/dev/null
fi
chown root:dissonance "$ETC" "$ETC"/*
chmod 0750 "$ETC"
chmod 0640 "$ETC"/*

echo "→ service systemd"
cat > /etc/systemd/system/dissonance.service <<EOF
[Unit]
Description=Dissonance (discussion, salons vocaux, XMPP)
After=network-online.target
Wants=network-online.target

[Service]
User=dissonance
Group=dissonance
WorkingDirectory=$DATA
ExecStart=/usr/local/bin/dissonance -config $INI
Restart=on-failure
RestartSec=3
LimitNOFILE=65536
AmbientCapabilities=CAP_NET_BIND_SERVICE
CapabilityBoundingSet=CAP_NET_BIND_SERVICE
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
PrivateDevices=true
ReadWritePaths=$DATA
ReadOnlyPaths=$ETC

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload

# pare-feu (seulement s'il est actif)
PORTS="$PORT 5222 5223"
[ -z "$DOMAIN" ] || PORTS="80 $PORTS"
if command -v ufw >/dev/null && ufw status 2>/dev/null | grep -q "Status: active"; then
  echo "→ pare-feu ufw : ports $PORTS"
  for p in $PORTS; do ufw allow "$p/tcp" >/dev/null; done
elif command -v firewall-cmd >/dev/null && firewall-cmd --state >/dev/null 2>&1; then
  echo "→ pare-feu firewalld : ports $PORTS"
  for p in $PORTS; do firewall-cmd --permanent --add-port="$p/tcp" >/dev/null; done
  firewall-cmd --reload >/dev/null
fi

echo "→ démarrage"
SINCE=$(date '+%Y-%m-%d %H:%M:%S')
systemctl enable --now dissonance >/dev/null 2>&1
sleep 4
if ! systemctl is-active --quiet dissonance; then
  journalctl -u dissonance --since "$SINCE" --no-pager | tail -20
  die "le service ne démarre pas (voir ci-dessus ; journalctl -u dissonance)"
fi

CODE=$(journalctl -u dissonance --since "$SINCE" --no-pager 2>/dev/null | sed -n "s/.*Code d'installation : \([A-Z0-9-]*\).*/\1/p" | tail -1)
echo
echo "Dissonance fonctionne : $URL"
if [ -n "$CODE" ]; then
  echo "Terminez la configuration dans le navigateur :"
  echo "    $URL/?setup=$CODE"
fi
[ -n "$DOMAIN" ] || echo "(certificat auto-signé : acceptez l'avertissement du navigateur la première fois)"
echo
echo "Commandes utiles :"
echo "  sudo systemctl status dissonance        état"
echo "  sudo journalctl -u dissonance -f        journal (et code d'installation)"
echo "  sudo nano $INI                           configuration, puis : sudo systemctl restart dissonance"
