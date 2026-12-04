#!/usr/bin/env bash
# 一键安装：curl -fsSL https://raw.githubusercontent.com/bear4f/clinic-board/main/install.sh | sudo bash
# 可选环境变量（写在 bash 前面，例如 ... | sudo DOMAIN=pb.example.com bash）：
#   DOMAIN=域名        启用 HTTPS（需已解析到本机，并开放 80/443 端口）；已安装的也可以用它切换成域名访问
#   EMAIL=邮箱         证书通知邮箱（Let's Encrypt），不填默认 admin@域名
#   HTTP_PORT=8080     不用域名时的访问端口
#   SEED_DEMO=0        不写入示例医生和预约
#   CN=1               国内服务器：用阿里云镜像安装 Docker
#   INSTALL_DIR=/opt/clinic-board   REPO=https://github.com/bear4f/clinic-board.git
set -euo pipefail

# 整个脚本包在函数里：用 curl | bash 运行时，bash 会先读完全部内容再执行，
# 避免中途的 docker 命令把剩余脚本当成输入读走
main() {

REPO="${REPO:-https://github.com/bear4f/clinic-board.git}"
DIR="${INSTALL_DIR:-/opt/clinic-board}"
DOMAIN="${DOMAIN:-}"
EMAIL="${EMAIL:-${DOMAIN:+admin@$DOMAIN}}"
HTTP_PORT="${HTTP_PORT:-8080}"

say()  { printf '\033[1;35m▶ %s\033[0m\n' "$*"; }
ok()   { printf '\033[1;32m✔ %s\033[0m\n' "$*"; }
die()  { printf '\033[1;31m✘ %s\033[0m\n' "$*" >&2; exit 1; }

[ "$(id -u)" = 0 ] || die "请用 root 运行（命令前加 sudo）"

pkg_install() {
  if command -v apt-get >/dev/null; then apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "$@"
  elif command -v dnf >/dev/null; then dnf install -y -q "$@"
  elif command -v yum >/dev/null; then yum install -y -q "$@"
  else die "请先手动安装：$*"; fi
}

say "检查依赖 ..."
command -v git  >/dev/null || pkg_install git
command -v curl >/dev/null || pkg_install curl
if ! command -v docker >/dev/null; then
  say "安装 Docker ..."
  curl -fsSL https://get.docker.com -o /tmp/get-docker.sh
  if [ "${CN:-0}" = 1 ]; then sh /tmp/get-docker.sh --mirror Aliyun; else sh /tmp/get-docker.sh; fi
  systemctl enable --now docker >/dev/null 2>&1 || true
fi
docker compose version >/dev/null 2>&1 || pkg_install docker-compose-plugin || die "缺少 docker compose 插件"

if [ -d "$DIR/.git" ]; then
  say "已存在 $DIR，获取最新代码 ..."
  git -C "$DIR" fetch -q --tags --force origin
else
  say "下载程序到 $DIR ..."
  git clone -q "$REPO" "$DIR"
fi
cd "$DIR"

FIRST=0
if [ ! -f .env ]; then
  FIRST=1
  PW="$(LC_ALL=C tr -dc 'a-km-z2-9' </dev/urandom 2>/dev/null | head -c 8 || true)"
  if [ -n "$DOMAIN" ]; then PROF=https; BIND=127.0.0.1; TP=1; CS=1; else PROF=; BIND=0.0.0.0; TP=0; CS=0; fi
  cat > .env <<EOF
ADMIN_USER=admin
ADMIN_PASSWORD=$PW
TZ=Asia/Shanghai
SEED_DEMO=${SEED_DEMO:-1}
HTTP_PORT=$HTTP_PORT
BIND_ADDR=$BIND
DOMAIN=$DOMAIN
ACME_EMAIL=$EMAIL
COMPOSE_PROFILES=$PROF
TRUST_PROXY=$TP
COOKIE_SECURE=$CS
SESSION_HOURS=12
BACKUP_KEEP=30
APP_VERSION=dev
EOF
  chmod 600 .env
elif [ -n "$DOMAIN" ]; then
  # 已安装：切换为域名 + HTTPS 访问
  say "切换为域名访问：$DOMAIN"
  for kv in "DOMAIN=$DOMAIN" "ACME_EMAIL=$EMAIL" "COMPOSE_PROFILES=https" "BIND_ADDR=127.0.0.1" "TRUST_PROXY=1" "COOKIE_SECURE=1"; do
    k="${kv%%=*}"; if grep -q "^$k=" .env; then sed -i "s|^$k=.*|$kv|" .env; else echo "$kv" >> .env; fi
  done
fi

if [ -n "$DOMAIN" ]; then
  # 80/443 端口检查与防火墙放行
  if command -v ss >/dev/null && ss -ltnp 2>/dev/null | grep -E ':(80|443)\s' | grep -vq docker; then
    echo "  ⚠ 80 或 443 端口已被其他程序占用（如 nginx），请先停止它，否则无法启用 HTTPS："
    ss -ltnp 2>/dev/null | grep -E ':(80|443)\s' | grep -v docker | sed 's/^/    /'
  fi
  if command -v ufw >/dev/null && ufw status 2>/dev/null | grep -q 'Status: active'; then ufw allow 80/tcp >/dev/null; ufw allow 443 >/dev/null; fi
  if command -v firewall-cmd >/dev/null && firewall-cmd --state >/dev/null 2>&1; then
    firewall-cmd -q --permanent --add-service=http --add-service=https && firewall-cmd -q --reload || true
  fi
fi

chmod +x clinic.sh install.sh
ln -sf "$DIR/clinic.sh" /usr/local/bin/clinic

# 默认部署 main 分支最新版本；可用 VERSION=v1.0.0 或提交号固定版本
TARGET="${VERSION:-origin/main}"
if [ "$FIRST" = 1 ]; then
  git -c advice.detachedHead=false checkout -q "$TARGET"
  mkdir -p data && chown -R 1000:1000 data
  V="$(git describe --tags --exact-match 2>/dev/null || echo "v$(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' package.json | head -n1)-$(git rev-parse --short HEAD)")"; sed -i "s|^APP_VERSION=.*|APP_VERSION=$V|" .env
  say "构建并启动 $V（首次需要几分钟）..."
  APP_VERSION="$V" docker compose up -d --build </dev/null
else
  clinic update "$TARGET" </dev/null || true
  # 让 .env 的变更（如新启用的 HTTPS）生效
  docker compose up -d --remove-orphans </dev/null
fi

say "等待服务启动 ..."
for i in $(seq 1 45); do docker compose exec -T app wget -qO- http://127.0.0.1:8080/healthz </dev/null >/dev/null 2>&1 && break; sleep 2; done

. ./.env
IP="$(curl -fsS -4 --max-time 5 https://api.ipify.org 2>/dev/null || hostname -I | awk '{print $1}')"
echo
ok "安装完成！版本 $(grep '^APP_VERSION=' .env | cut -d= -f2)"
if [ -n "${DOMAIN:-}" ]; then
  echo "  访问地址：https://$DOMAIN"
  echo "  证书：自动申请 Let's Encrypt（90 天，自动续期），申请不到时自动使用自签证书"
  echo "  如开了 Cloudflare 小黄云：SSL/TLS 加密模式请选“完全（Full）”，不要选“灵活（Flexible）”"
else
  echo "  访问地址：http://$IP:$HTTP_PORT"
  echo "  （提示：正式使用请绑定域名启用 HTTPS，避免密码和顾客信息明文传输）"
fi
if [ "$FIRST" = 1 ]; then
  echo "  管理员账号：$ADMIN_USER"
  echo "  初始密码：  $ADMIN_PASSWORD   （首次登录后会要求修改）"
fi
echo
echo "  常用命令：clinic update（更新）  clinic rollback（回滚）  clinic backup（备份）  clinic status"
}

main "$@"
