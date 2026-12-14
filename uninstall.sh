#!/bin/sh
# Undoes install.sh, item by item, and nothing else: only symlinks that point into a loomr checkout (or the loomr mod
# install.sh linked), the loomr-flockbook copy patch.js marked as its own, the flockbook-modfeed helper install.sh marked
# as its own, the loomr guard hooks (Claude Code, AGY, Codex) and the two keys.json entries install.sh added. Flockbook's own mods/flockbook,
# its own helper and every other user file are never touched.
#   --dry-run      print every item it would remove or restore, change nothing
#   --purge-state  also delete <repo>/.state (threads, history), <repo>/bin and the Herdr data/ + shared.json state of
#                  loomr's mods. Without it .state is kept.
set -eu
src=$(cd "$(dirname "$0")" && pwd)
dst="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
loomr_mod="${LOOMR_MOD_SRC:-$src/mods/loomr}"
launchctl_bin="${LOOMR_LAUNCHCTL:-launchctl}"
label=com.local.loomr-serve
dry=0
purge=0
for a in "$@"; do
  case "$a" in
    --dry-run|-n) dry=1 ;;
    --purge-state) purge=1 ;;
    -h|--help) sed -n '2,9p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "uninstall.sh: unknown option $a (try --help)" >&2; exit 2 ;;
  esac
done
[ "$dry" = 1 ] && echo "dry run: nothing is changed"

say() { printf '%-6s %s\n' "$1" "$2"; }
# A loomr link: a symlink whose target lies in this checkout, the usual ~/loomr checkout or an older loomr home.
ours() {
  [ -L "$1" ] || return 1
  t=$(readlink "$1")
  case "$t" in
    "$src"/*|"$HOME/loomr"/*|"$HOME/loom"/*|"$HOME/herdr-spec01"/*) return 0 ;;
  esac
  return 1
}
unlink_ours() {
  if ours "$1"; then
    if [ "$dry" = 1 ]; then say would "unlink $1 -> $(readlink "$1")"; else rm -f "$1"; say unlink "$1"; fi
    return 0
  fi
  [ -e "$1" ] || [ -L "$1" ] && say keep "$1 (not a loomr link)"
  return 1
}
remove_dir() {
  if [ "$dry" = 1 ]; then say would "remove $1"; else rm -rf "$1"; say remove "$1"; fi
}
loomr_cli() {
  if [ -x "$src/bin/loomr" ]; then "$src/bin/loomr" "$@"
  elif command -v bun >/dev/null; then bun "$src/cli/feed.js" "$@"
  else echo "skip   $*: neither $src/bin/loomr nor bun is here" >&2; return 0
  fi
}
flag=""
[ "$dry" = 1 ] && flag=--dry-run

# a) the launchd service of loomr serve: bootout first, then its plist.
plist="$HOME/Library/LaunchAgents/$label.plist"
if [ -f "$plist" ]; then
  if [ "$dry" = 1 ]; then say would "bootout gui/$(id -u)/$label, remove $plist"
  else
    if command -v "$launchctl_bin" >/dev/null; then "$launchctl_bin" bootout "gui/$(id -u)/$label" 2>/dev/null || true; fi
    rm -f "$plist"; say remove "$plist (launchd $label booted out)"
  fi
fi

# e) the loomr guard hooks in Claude Code's settings.json and AGY's and Codex's hooks.json (pure JS, every other hook kept).
# shellcheck disable=SC2086
loomr_cli guard uninstall $flag

# d) skill links.
for target in "$HOME/.claude/skills" "$HOME/.agents/skills"; do
  [ -d "$target" ] || continue
  for skill in "$target"/*; do
    case "$(readlink "$skill" 2>/dev/null)" in */skills/*) ours "$skill" && unlink_ours "$skill" ;; esac
  done
done

# c) Herdr: the loomr / spec01 mod links, the marked loomr-flockbook copy, loomr's layouts and themes. Never mods/flockbook.
gone=""
m="$dst/mods/loomr"
if [ -L "$m" ] && [ "$(readlink "$m")" = "$loomr_mod" ]; then
  if [ "$dry" = 1 ]; then say would "unlink $m -> $loomr_mod"; else rm -f "$m"; say unlink "$m"; fi
elif [ -e "$m" ] || [ -L "$m" ]; then unlink_ours "$m" || true
fi
for m in "$dst"/mods/spec01-*; do
  [ -e "$m" ] || [ -L "$m" ] || continue
  unlink_ours "$m" || true
done
lf="$dst/mods/loomr-flockbook"
if [ -L "$lf" ]; then unlink_ours "$lf" || true
elif [ -d "$lf" ]; then
  if [ -f "$lf/.loomr-flockbook" ]; then remove_dir "$lf"; else say keep "$lf (no .loomr-flockbook mark: not built by loomr)"; fi
fi
# The chat helper, only with install.sh's mark. flockbook/install.json is the record of Flockbook's own installer: it puts
# its helper at the same path, so from then on the binary is Flockbook's and only the mark goes.
hb="$dst/flockbook/bin"
helper="$hb/flockbook-modfeed"
if [ -f "$hb/.loomr-installed" ]; then
  if [ -f "$dst/flockbook/install.json" ]; then say keep "$helper (Flockbook is installed and uses it)"; helper=""; fi
  for p in "$helper" "$hb/.loomr-installed"; do
    [ -n "$p" ] && [ -e "$p" ] || continue
    if [ "$dry" = 1 ]; then say would "remove $p"; else rm -f "$p"; say remove "$p"; fi
  done
  [ "$dry" = 1 ] || rmdir "$hb" "$dst/flockbook" 2>/dev/null || true
elif [ -e "$helper" ] || [ -L "$helper" ]; then say keep "$helper (no .loomr-installed mark: not installed by loomr)"
fi
# The names install.sh links (this checkout's files) plus the ones it has linked over time.
names() { for f in "$src/$1"/*.json; do [ -f "$f" ] && basename "$f" .json; done; echo "$2" | tr ' ' '\n'; }
for kind in layouts themes; do
  [ "$kind" = layouts ] && extra="loomr loomr-flockbook spec01 glass linear-light" || extra="spec01 glass linear-light linear-dark"
  for name in $(names "$kind" "$extra" | sort -u); do
    f="$dst/$kind/$name.json"
    [ -e "$f" ] || [ -L "$f" ] || continue
    if unlink_ours "$f" && [ "$kind" = layouts ]; then gone="$gone${gone:+,}$name"; fi
  done
done
for name in loomr loomr-flockbook; do
  [ -e "$dst/layouts/$name.json" ] || [ -L "$dst/layouts/$name.json" ] || case ",$gone," in *",$name,"*) ;; *) gone="$gone${gone:+,}$name" ;; esac
done
herdr_json() {
  command -v bun >/dev/null || { echo "skip   $dst/keys.json, shared.json: bun is not here" >&2; return 0; }
  pflag=""
  [ "$purge" = 1 ] && pflag=--purge-state
  # shellcheck disable=SC2086
  bun "$src/cli/uninstall.js" herdr "$dst" --gone "$gone" $flag $pflag
}
[ -d "$dst" ] && herdr_json

# b) the loomr / loom / feed commands on PATH.
for name in loomr loom feed; do
  p="$HOME/.local/bin/$name"
  [ -L "$p" ] || { [ -e "$p" ] && say keep "$p (not a symlink)"; continue; }
  case "$(readlink "$p")" in
    */bin/loomr) if [ "$dry" = 1 ]; then say would "unlink $p -> $(readlink "$p")"; else rm -f "$p"; say unlink "$p"; fi ;;
    *) unlink_ours "$p" || true ;;
  esac
done

# f) --purge-state: the local data and build output, and Herdr's state of loomr's mods.
if [ "$purge" = 1 ]; then
  [ -e "$src/.state" ] && remove_dir "$src/.state"
  for name in loomr loom feed; do
    p="$src/bin/$name"
    [ -e "$p" ] || [ -L "$p" ] || continue
    if [ "$dry" = 1 ]; then say would "remove $p"; else rm -f "$p"; say remove "$p"; fi
  done
  for p in "$src"/bin/loomr.tmp.*; do [ -e "$p" ] && { if [ "$dry" = 1 ]; then say would "remove $p"; else rm -f "$p"; say remove "$p"; fi; }; done
  [ "$dry" = 0 ] && [ -d "$src/bin" ] && rmdir "$src/bin" 2>/dev/null && say remove "$src/bin"
  for name in loomr loomr-flockbook spec01-pane spec01-panel spec01-rail spec01-tabs spec01-feed; do
    [ -d "$dst/data/$name" ] && remove_dir "$dst/data/$name"
  done
else
  [ -d "$src/.state" ] && say keep "$src/.state (threads and history; add --purge-state to delete it too)"
fi
[ "$dry" = 1 ] && echo "dry run done: nothing was changed" || echo "loomr uninstalled"
