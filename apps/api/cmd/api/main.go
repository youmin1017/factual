package main

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	// The image has no zone files: TZ (Asia/Taipei) needs them built in, so
	// "today" (schedules posting, statements closing) is the owner's day.
	_ "time/tzdata"

	"factual/apps/api/internal/config"
	"factual/apps/api/internal/database"
	"factual/apps/api/internal/domain/calendar"
	"factual/apps/api/internal/domain/identity"
	"factual/apps/api/internal/domain/ledger"
	"factual/apps/api/internal/invos"
	"factual/apps/api/internal/secretbox"
	"factual/apps/api/internal/server"
	"factual/apps/api/internal/shared/events"
	"factual/apps/api/internal/webui"
)

// version is set by the container build (-ldflags "-X main.version=...").
var version = "dev"

func main() {
	if len(os.Args) > 1 && os.Args[1] == "healthcheck" {
		os.Exit(healthcheck())
	}
	if err := run(); err != nil {
		slog.Error("fatal", "err", err)
		os.Exit(1)
	}
}

func run() error {
	cfg, err := config.Load()
	if err != nil {
		return err
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	startCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()

	pool, err := database.Open(startCtx, cfg.DatabaseURL)
	if err != nil {
		return err
	}
	defer pool.Close()

	if cfg.AutoMigrate {
		applied, err := database.Migrate(startCtx, pool)
		if err != nil {
			return err
		}
		if applied > 0 {
			slog.Info("applied migrations", "count", applied)
		}
	}

	box, err := secretbox.New(cfg.Auth.EncryptionKey)
	if err != nil {
		return err
	}
	if !box.HasKey() {
		slog.Warn("FACTUAL_ENCRYPTION_KEY is not set: OIDC login is unavailable")
	}
	identitySvc := identity.New(pool, cfg.Auth, identity.NewOIDC(pool, box, cfg.PublicURL))
	// OAuth for the Claude connector (ADR-186): the instance is its own
	// authorization server at its public origin.
	identitySvc.SetIssuer(cfg.PublicURL)

	created, err := identitySvc.EnsureBootstrapAdmin(startCtx)
	if err != nil {
		return err
	}
	if created {
		slog.Info("created bootstrap admin; change its password after the first login", "username", cfg.Auth.BootstrapAdmin.Username)
	}
	go identitySvc.RunCleanup(ctx, time.Hour)

	cal := calendar.New(pool)
	ledgerSvc := ledger.New(pool, cal, box)
	ledgerSvc.SetEvents(events.New())
	go ledgerSvc.RunScheduler(ctx, time.Hour)
	ledgerSvc.SetInvoiceClient(invos.New(cfg.InvosMCPURL))
	go ledgerSvc.RunInvoiceSync(ctx, time.Hour)

	web := webui.FS()
	if web == nil {
		slog.Info("built without the web app; only the API is served")
	}
	e, err := server.New(server.Deps{DB: pool, Identity: identitySvc, Ledger: ledgerSvc, Calendar: cal, Web: web, APIDocs: cfg.APIDocs})
	if err != nil {
		return err
	}

	go func() {
		<-ctx.Done()
		shutdownCtx, c := context.WithTimeout(context.Background(), 10*time.Second)
		defer c()
		_ = e.Shutdown(shutdownCtx)
	}()

	slog.Info("listening", "addr", cfg.HTTPAddr, "public_url", cfg.PublicURL, "version", version)
	if err := e.Start(cfg.HTTPAddr); err != nil && !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}
