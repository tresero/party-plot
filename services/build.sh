#!/bin/bash
# Test and build passkeyd in a throwaway Go container (the host's Go is too old), check it with govulncheck, and install
# it to /usr/local/bin/partyplot-passkeyd. Then: systemctl restart partyplot-passkey
# To update the libraries: ./build.sh update
set -euo pipefail
cd "$(dirname "$0")"
GO_IMAGE=golang:1.27-alpine
update=""
[[ ${1:-} == update ]] && update="go get -u ./... && "
docker run --rm --network host -v "$PWD":/src -v /var/cache/partyplot-go:/go/pkg/mod -w /src "$GO_IMAGE" sh -c "
  ${update}go mod tidy && test -z \"\$(gofmt -l .)\" && go vet ./... && go test ./... &&
  CGO_ENABLED=0 go build -trimpath -ldflags='-s -w' -o bin/passkeyd ./cmd/passkeyd &&
  go run golang.org/x/vuln/cmd/govulncheck@latest ./..."
install -o root -g root -m 755 bin/passkeyd /usr/local/bin/partyplot-passkeyd
rm -rf bin
echo "Installed /usr/local/bin/partyplot-passkeyd"
