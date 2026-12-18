// passkeyd: passkey sign-in for Party Plot. The logic is in internal/passkeyd; this only wires up settings, the
// database and the listener (127.0.0.1:3004, or a Unix socket when PASSKEY_LISTEN is a path).
package main

import (
	"context"
	"errors"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"partyplot/services/internal/passkeyd"
)

func main() {
	log.SetFlags(0)
	settings, err := passkeyd.SettingsFromEnv(os.Getenv, os.ReadFile)
	if err != nil {
		log.Fatal(err)
	}
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	pool, err := pgxpool.New(ctx, settings.DB)
	if err != nil {
		log.Fatalf("database: %v", err)
	}
	defer pool.Close()

	srv, err := passkeyd.NewServer(settings.Config, passkeyd.PGStore{DB: pool})
	if err != nil {
		log.Fatalf("webauthn config: %v", err)
	}

	var ln net.Listener
	if strings.HasPrefix(settings.Listen, "/") {
		_ = os.Remove(settings.Listen)
		if ln, err = net.Listen("unix", settings.Listen); err == nil {
			err = os.Chmod(settings.Listen, 0o660)
		}
	} else {
		ln, err = net.Listen("tcp", settings.Listen)
	}
	if err != nil {
		log.Fatalf("listen: %v", err)
	}

	httpSrv := &http.Server{Handler: srv.Handler(), ReadHeaderTimeout: 10 * time.Second, ReadTimeout: 30 * time.Second,
		WriteTimeout: 30 * time.Second, IdleTimeout: 60 * time.Second}
	go func() {
		<-ctx.Done()
		shutdown, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = httpSrv.Shutdown(shutdown)
	}()
	log.Printf("passkeyd listening on %s (RP %s, origins %s)", settings.Listen, settings.RPID, strings.Join(settings.Origins, " "))
	if err := httpSrv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
		log.Fatal(err)
	}
}
