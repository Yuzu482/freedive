#!/bin/zsh
# Start the local build only. Never fetch dependencies or install login items.
emulate -LR zsh
set -e
cd -- "${0:A:h}"
umask 077
export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin:$HOME/.local/opt/node/bin"
if [[ ! -f lib/standalone/main.js || ! -x native/.build/debug/Freedive || ! -x native/.build/debug/FreediveFocus ]]; then
  print -u2 '找不到本机构建。请在项目目录执行 npm run build:freedive。'
  exit 66
fi
if (( $+commands[fnm] )) && fnm exec --using=24.24.0 node -e 'process.exit(0)' >/dev/null 2>&1; then
  exec fnm exec --using=24.24.0 node lib/standalone/main.js "$@"
fi
if (( $+commands[node] )) && node -e 'const [a,b,c]=process.versions.node.split(".").map(Number);process.exit(a===24&&(b>22||b===22&&c>=3)||a===26&&(b>13||b===13&&c>=1)||a>26?0:1)'; then
  exec node lib/standalone/main.js "$@"
fi
print -u2 '未找到可用的 Node.js。建议使用项目 .nvmrc 指定的 24.24.0。'
exit 69
