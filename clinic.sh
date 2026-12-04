#!/usr/bin/env bash
# clinic —— 手术室与光电排班 运维命令（install.sh 会把它链接到 /usr/local/bin/clinic）
#
#   clinic status              查看运行状态和当前版本
#   clinic update [版本]       一键更新到 GitHub 最新版：自动备份 → 拉取 → 构建 → 健康检查，失败自动回滚
#   clinic rollback [版本]     回到更新前的版本（或指定版本 / 提交号）
#   clinic versions            列出可用版本和更新历史
#   clinic backup              立即备份数据库
#   clinic restore <文件名>    用 data/backups 里的备份恢复数据库
#   clinic reset-admin [账号]  忘记管理员密码时重置
#   clinic logs | restart | stop | start
set -euo pipefail

DIR="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")" && pwd)"
cd "$DIR"
mkdir -p .deploy data
HIST=.deploy/history

say()  { printf '\033[1;35m▶ %s\033[0m\n' "$*"; }
ok()   { printf '\033[1;32m✔ %s\033[0m\n' "$*"; }
warn() { printf '\033[1;33m! %s\033[0m\n' "$*"; }
die()  { printf '\033[1;31m✘ %s\033[0m\n' "$*" >&2; exit 1; }
dc()   { docker compose "$@"; }

[ -f .env ] || die "缺少 .env，请先运行 install.sh"
cur_ver()  { # 有标签用标签，否则用 v<package.json 版本>-<提交号>
  git describe --tags --exact-match 2>/dev/null && return
  echo "v$(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' package.json | head -n1)-$(git rev-parse --short HEAD 2>/dev/null || echo dev)"; }
set_env()  { if grep -q "^$1=" .env; then sed -i "s|^$1=.*|$1=$2|" .env; else echo "$1=$2" >> .env; fi; }
running()  { [ -n "$(dc ps -q app 2>/dev/null)" ]; }
fix_perm() { chown -R 1000:1000 data 2>/dev/null || true; }

healthy() {
  local i
  for i in $(seq 1 45); do
    if dc exec -T app wget -qO- http://127.0.0.1:8080/healthz </dev/null >/dev/null 2>&1; then return 0; fi
    sleep 2
  done
  return 1
}

do_backup() { # $1 = 标签
  local tag="${1:-manual}"
  if running; then
    dc exec -T app node --disable-warning=ExperimentalWarning server/cli.js backup "$tag" </dev/null | tail -n1 | sed 's|.*data/backups/||'
  elif [ -f data/clinic.db ]; then
    mkdir -p data/backups
    local f="clinic-$(date +%Y%m%d-%H%M%S)-$tag.db"
    cp data/clinic.db "data/backups/$f"; fix_perm; echo "$f"
  fi
}

deploy() { # $1 = git 引用（标签 / 提交 / origin/main）
  git -c advice.detachedHead=false checkout -q "$1"
  local v; v="$(cur_ver)"
  set_env APP_VERSION "$v"
  fix_perm
  say "构建并启动 $v ..."
  APP_VERSION="$v" dc up -d --build --remove-orphans
}


cmd="${1:-status}"; shift || true
case "$cmd" in
  status)
    dc ps
    echo "当前版本：$(cur_ver)"
    git fetch -q origin 2>/dev/null && [ "$(git rev-parse HEAD)" != "$(git rev-parse origin/main)" ] && echo "有新版本：执行 clinic update 更新" || echo "已是最新版本"
    ;;
  update|upgrade)
    say "获取最新代码 ..."
    git fetch -q --tags --force origin
    target="${1:-origin/main}"
    [ "$target" = main ] && target=origin/main
    git rev-parse -q --verify "$target^{commit}" >/dev/null || die "找不到版本 $target（用 clinic versions 查看）"
    prev_commit="$(git rev-parse HEAD)"; prev_ver="$(cur_ver)"
    if [ "$(git rev-parse "$target^{commit}")" = "$prev_commit" ] && running; then ok "已是 $prev_ver，无需更新"; exit 0; fi
    say "更新前备份数据库 ..."
    bk="$(do_backup pre-update || true)"; [ -n "$bk" ] && ok "备份：data/backups/$bk"
    echo "$(date '+%F %T') $prev_ver $prev_commit ${bk:-none}" >> "$HIST"
    deploy "$target"
    if healthy; then
      ok "已更新：$prev_ver → $(cur_ver)"
      docker image prune -f >/dev/null 2>&1 || true
    else
      warn "新版本启动失败，自动回滚到 $prev_ver ..."
      dc logs --tail 40 app || true
      deploy "$prev_commit"
      healthy && ok "已回滚到 $prev_ver" || die "回滚后仍未启动，请执行 clinic logs 查看"
      exit 1
    fi
    ;;
  rollback)
    if [ -n "${1:-}" ]; then target="$1"; git fetch -q --tags origin || true
    else
      [ -s "$HIST" ] || die "没有更新历史，可用 clinic rollback v1.0.0 指定版本"
      target="$(tail -n1 "$HIST" | awk '{print $4}')"
    fi
    git rev-parse -q --verify "$target^{commit}" >/dev/null || die "找不到版本 $target"
    prev_ver="$(cur_ver)"
    bk="$(do_backup pre-rollback || true)"
    echo "$(date '+%F %T') $prev_ver $(git rev-parse HEAD) ${bk:-none}" >> "$HIST"
    deploy "$target"
    healthy && ok "已回滚：$prev_ver → $(cur_ver)（数据保留不变；如需恢复数据用 clinic restore）" || die "启动失败，请执行 clinic logs 查看"
    ;;
  versions)
    git fetch -q --tags origin 2>/dev/null || true
    echo "当前版本：$(cur_ver)"
    echo "GitHub 上最近的版本（新→旧，可用 clinic update <提交号> 或 clinic rollback <提交号>）："
    git log -15 --format='  %h  %cd  %s' --date=format:'%Y-%m-%d %H:%M' origin/main
    t="$(git tag -l 'v*' --sort=-v:refname | head -n 10 | tr '\n' ' ')"; [ -n "$t" ] && echo "版本标签：$t"
    echo "最近更新记录（时间 / 更新前版本 / 提交 / 备份）："; [ -s "$HIST" ] && tail -n 10 "$HIST" | sed 's/^/  /' || echo "  （无）"
    ;;
  backup)
    f="$(do_backup manual)"; [ -n "$f" ] && ok "已备份：$DIR/data/backups/$f" || die "没有可备份的数据库"
    ;;
  restore)
    f="${1:-}"; [ -n "$f" ] || { echo "用法：clinic restore <备份文件名>"; ls -1t data/backups 2>/dev/null | head -n 15; exit 1; }
    f="$(basename "$f")"; [ -f "data/backups/$f" ] || die "找不到 data/backups/$f"
    say "先备份当前数据 ..."; do_backup pre-restore >/dev/null || true
    dc stop app
    cp "data/backups/$f" data/clinic.db; rm -f data/clinic.db-wal data/clinic.db-shm; fix_perm
    dc start app
    healthy && ok "已从 $f 恢复" || die "启动失败，请执行 clinic logs 查看"
    ;;
  reset-admin)
    running || die "服务未运行，请先 clinic start"
    dc exec -T app node --disable-warning=ExperimentalWarning server/cli.js reset-admin ${1:+"$1"}
    ;;
  logs)    dc logs --tail 200 -f app ;;
  restart) fix_perm; dc restart ;;
  stop)    dc stop ;;
  start)   fix_perm; APP_VERSION="$(cur_ver)" dc up -d ;;
  *) sed -n '2,13p' "$0" | sed 's/^# \{0,1\}//' ;;
esac
