#!/bin/zsh
emulate -LR zsh
if [[ $# == 1 && "$1" == "--check" ]]; then exec "${0:A:h}/Freedive.command" --check; fi
exec "${0:A:h}/Freedive.command" --practice "$@"
