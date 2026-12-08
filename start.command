#!/bin/bash
cd "$(dirname "$0")"
command -v node >/dev/null || { echo "Node.js is not installed. Install the LTS version from https://nodejs.org and run this again."; read -r; exit 1; }
export NODE_ENV=development PORT=3000
(sleep 2; (open http://localhost:3000 || xdg-open http://localhost:3000) >/dev/null 2>&1) &
node --disable-warning=ExperimentalWarning server/index.js
