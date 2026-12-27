#!/bin/bash
# -*- coding: utf-8, tab-width: 2 -*-


function clonify_cli_init () {
  export LANG{,UAGE}=en_US.UTF-8  # make error messages search engine-friendly
  set -o errexit -o pipefail
  trap 'echo T: "Failed at $BASH_SOURCE line $LINENO: $BASH_COMMAND" >&2' ERR
  local ESBR_DIR="$(readlink -m -- "$BASH_SOURCE"/../..)"
  cd -- "$ESBR_DIR" || return $?

  local TESTCASE_NAME="$1"; shift
  local GITHUB_REPO="$1"; shift

  echo
  local TESTCASE_DIR="tmp.testcases/$TESTCASE_NAME"
  local PKJS="$TESTCASE_DIR/package.json"
  clonify_maybe_clone
  echo -n D: 'Verify package meta data: '
  jq --raw-output --compact-output '[.name, .version]' -- "$PKJS"
  cd -- "$TESTCASE_DIR"

  export ESBR_SFM="$ESBR_DIR/fx/simpleFromManifest.js"
  echo "require(process.env.ESBR_SFM)(require, {
    saveDir: '',
    minify: true,
    })" | nodejs -
  local OUTF="$TESTCASE_NAME".static.js
  [ -f "$OUTF" ] && [ -s "$OUTF" ]
}


function clonify_maybe_clone () {
  echo -n D: "Ensure we have $TESTCASE_DIR: "
  if [ -f "$PKJS" ]; then echo 'we do.'; return 0; fi
  echo "Need to obtain. $PKJS"
  ghciu -Q repo_unpacker dest="$TESTCASE_DIR" src="ghtar:$GITHUB_REPO" \
    install=no "$TESTCASE_NAME"
}










[ "$1" != --lib ] || return 0; clonify_cli_init "$@"; exit $?
