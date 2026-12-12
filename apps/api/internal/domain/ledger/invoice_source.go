package ledger

import (
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"
	openapi_types "github.com/oapi-codegen/runtime/types"

	"factual/apps/api/internal/api"
	"factual/apps/api/internal/domain/ledger/internal/db"
	"factual/apps/api/internal/invos"
	"factual/apps/api/internal/shared/apperr"
	"factual/apps/api/internal/shared/reqctx"
)

// Invoices from 發票存摺 (ADR-210): each user may save a key of their own,
// with which the API fetches their invoices from the app's MCP server,
// hourly in the background and on `:sync`. Nothing is recorded by it;
// matching and recording are the owner's (invoices.go).

const (
	// invoiceSyncEvery is how old a fetch is before the job fetches again.
	invoiceSyncEvery = 12 * time.Hour
	// invoiceFirstPeriods are fetched the first time: a year.
	invoiceFirstPeriods = 6
	// invoiceRemindDays before a key expires, its owner is told.
	invoiceRemindDays = 7
	// invoicesKind is the notifications' kind.
	invoicesKind = "invoices"
)

var (
	errNoInvoiceSource   = errors.New("no invoice source")
	errInvoiceKeyInvalid = errors.New("the invoice key was refused before")
	errInvoiceKeyExpired = errors.New("the invoice key has expired")
)

// SetInvoiceClient gives the service the client of 發票存摺's server
// (nil: invoices are not fetched).
func (s *Service) SetInvoiceClient(c *invos.Client) { s.invos = c }

// sourceAD binds a sealed key to its user.
func sourceAD(user uuid.UUID) string { return "invoice-source:" + user.String() }

func (h *Handlers) GetInvoiceSource(ctx context.Context, _ api.GetInvoiceSourceRequestObject) (api.GetInvoiceSourceResponseObject, error) {
	out, err := h.s.invoiceSource(ctx, reqctx.Caller(ctx).UserID)
	if err != nil {
		return nil, err
	}
	return api.GetInvoiceSource200JSONResponse(out), nil
}

func (h *Handlers) SaveInvoiceSource(ctx context.Context, req api.SaveInvoiceSourceRequestObject) (api.SaveInvoiceSourceResponseObject, error) {
	user := reqctx.Caller(ctx).UserID
	b := req.Body
	expires := pgtype.Date{}
	if b.ExpiresOn != nil {
		expires = pgDate(b.ExpiresOn.Time)
	}
	if b.Key == nil {
		n, err := h.s.q.SetInvoiceSourceExpiry(ctx, db.SetInvoiceSourceExpiryParams{UserID: user, ExpiresOn: expires})
		if err != nil {
			return nil, err
		}
		if n == 0 {
			return nil, apperr.BadRequest("key_required", "no key is saved yet")
		}
	} else {
		if !h.s.box.HasKey() {
			return nil, apperr.BadRequest("encryption_key_missing", "FACTUAL_ENCRYPTION_KEY is not configured on the server")
		}
		key := strings.TrimSpace(*b.Key)
		if key == "" || strings.ContainsAny(key, " \t\r\n") {
			return nil, apperr.BadRequest("invalid_key", "a key is one word, as the app shows it")
		}
		if err := h.s.checkInvoiceKey(ctx, key); err != nil {
			return nil, invoiceFetchError(err)
		}
		sealed, err := h.s.box.Seal([]byte(key), sourceAD(user))
		if err != nil {
			return nil, err
		}
		hint := []rune(key)
		err = h.s.q.SaveInvoiceSource(ctx, db.SaveInvoiceSourceParams{
			UserID: user, KeySealed: sealed, KeyHint: string(hint[max(len(hint)-4, 0):]), ExpiresOn: expires,
		})
		if err != nil {
			return nil, err
		}
		// Fetched at once; a failure is kept on the source, which shows it.
		if err := h.s.syncInvoices(ctx, user); err != nil {
			slog.Warn("fetch invoices after saving a key", "user", user, "err", err)
		}
	}
	out, err := h.s.invoiceSource(ctx, user)
	if err != nil {
		return nil, err
	}
	return api.SaveInvoiceSource200JSONResponse(out), nil
}

func (h *Handlers) DeleteInvoiceSource(ctx context.Context, _ api.DeleteInvoiceSourceRequestObject) (api.DeleteInvoiceSourceResponseObject, error) {
	if err := h.s.q.DeleteInvoiceSource(ctx, reqctx.Caller(ctx).UserID); err != nil {
		return nil, err
	}
	return api.DeleteInvoiceSource204Response{}, nil
}

func (h *Handlers) SyncInvoices(ctx context.Context, _ api.SyncInvoicesRequestObject) (api.SyncInvoicesResponseObject, error) {
	user := reqctx.Caller(ctx).UserID
	switch err := h.s.syncInvoices(ctx, user); {
	case errors.Is(err, errNoInvoiceSource):
		return nil, apperr.New(http.StatusNotFound, "not_found", "no 發票存摺 key is saved")
	case errors.Is(err, errInvoiceKeyInvalid):
		return nil, apperr.New(http.StatusConflict, "invoice_key_invalid", "發票存摺 refused the key; save a new one")
	case errors.Is(err, errInvoiceKeyExpired):
		return nil, apperr.New(http.StatusConflict, "invoice_key_expired", "the key has expired; save a new one")
	case err != nil:
		return nil, invoiceFetchError(err)
	}
	out, err := h.s.invoiceSource(ctx, user)
	if err != nil {
		return nil, err
	}
	return api.SyncInvoices200JSONResponse(out), nil
}

// invoiceFetchError is what the caller is told of a failed call.
func invoiceFetchError(err error) error {
	if errors.Is(err, invos.ErrUnauthorized) {
		return apperr.New(http.StatusUnprocessableEntity, "invoice_key_refused", "發票存摺 refused the key")
	}
	slog.Warn("reach 發票存摺", "err", err)
	return apperr.New(http.StatusBadGateway, "invoices_unreachable", "發票存摺 could not be reached")
}

// invoiceSource is the user's source as the API shows it.
func (s *Service) invoiceSource(ctx context.Context, user uuid.UUID) (api.InvoiceSource, error) {
	out := api.InvoiceSource{Status: api.InvoiceSourceStatusNone, CanSave: s.box.HasKey()}
	n, err := s.q.CountInvoices(ctx, user)
	if err != nil {
		return out, err
	}
	out.Invoices = n
	src, err := s.q.GetInvoiceSource(ctx, user)
	if isNoRows(err) {
		return out, nil
	}
	if err != nil {
		return out, err
	}
	out.Status = api.InvoiceSourceStatus(src.Status)
	if src.ExpiresOn.Valid {
		out.ExpiresOn = &openapi_types.Date{Time: src.ExpiresOn.Time}
		if src.Status == "ok" && src.ExpiresOn.Time.Before(s.today()) {
			out.Status = api.InvoiceSourceStatusExpired
		}
	}
	out.KeyHint = src.KeyHint
	out.Error = src.Error
	if src.SyncedAt.Valid {
		out.SyncedAt = &src.SyncedAt.Time
	}
	return out, nil
}

// checkInvoiceKey tries a key once.
func (s *Service) checkInvoiceKey(ctx context.Context, key string) error {
	session, err := s.invos.Open(ctx, key)
	if err != nil {
		return err
	}
	defer func() { _ = session.Close() }()
	return session.Check(ctx)
}

// fetchedPeriod is a period read whole.
type fetchedPeriod struct {
	period   string
	invoices []invos.Invoice
}

// syncInvoices fetches the user's recent periods and keeps them: the
// current and the previous one, or the last six the first time.
func (s *Service) syncInvoices(ctx context.Context, user uuid.UUID) error {
	src, err := s.q.GetInvoiceSource(ctx, user)
	if isNoRows(err) {
		return errNoInvoiceSource
	}
	if err != nil {
		return err
	}
	if src.Status != "ok" {
		return errInvoiceKeyInvalid
	}
	if src.ExpiresOn.Valid && src.ExpiresOn.Time.Before(s.today()) {
		return errInvoiceKeyExpired
	}
	key, err := s.box.Open(src.KeySealed, sourceAD(user))
	if err != nil {
		return fmt.Errorf("open the invoice key: %w", err)
	}
	n := 2
	if !src.SyncedAt.Valid {
		n = invoiceFirstPeriods
	}
	fetched, err := s.fetchInvoices(ctx, string(key), invos.Recent(s.now(), n))
	if errors.Is(err, invos.ErrUnauthorized) {
		changed, uerr := s.q.MarkInvoiceSourceRefused(ctx, db.MarkInvoiceSourceRefusedParams{UserID: user, Error: "發票存摺拒絕了這把金鑰"})
		if uerr != nil {
			return uerr
		}
		if changed > 0 {
			s.notify(ctx, []uuid.UUID{user}, invoicesKind, "發票存摺拒絕了你的金鑰（可能已在 App 刪除或到期），請到 設定 → 發票 換一把新的")
		}
		return err
	}
	if err != nil {
		if uerr := s.q.MarkInvoiceSourceFailed(ctx, db.MarkInvoiceSourceFailedParams{UserID: user, Error: "連不上發票存摺，或讀不懂它的回答"}); uerr != nil {
			return uerr
		}
		return err
	}
	err = s.inTx(ctx, func(q *db.Queries) error {
		for _, p := range fetched {
			if err := keepInvoices(ctx, q, user, p); err != nil {
				return err
			}
		}
		return q.MarkInvoiceSourceSynced(ctx, db.MarkInvoiceSourceSyncedParams{UserID: user, At: s.now()})
	})
	if err != nil {
		return err
	}
	return nil
}

// fetchInvoices reads the periods whole with one connection.
func (s *Service) fetchInvoices(ctx context.Context, key string, periods []string) ([]fetchedPeriod, error) {
	if s.invos == nil {
		return nil, errors.New("invoices are not fetched on this server")
	}
	session, err := s.invos.Open(ctx, key)
	if err != nil {
		return nil, err
	}
	defer func() { _ = session.Close() }()
	out := make([]fetchedPeriod, 0, len(periods))
	for _, p := range periods {
		invoices, err := session.List(ctx, p)
		if err != nil {
			return nil, err
		}
		out = append(out, fetchedPeriod{period: p, invoices: invoices})
	}
	return out, nil
}

// keepInvoices writes a period's invoices and drops those it no longer
// lists (voided). An empty answer drops nothing: a period does not lose
// every invoice, so it is more likely the app's than the user's doing.
func keepInvoices(ctx context.Context, q *db.Queries, user uuid.UUID, p fetchedPeriod) error {
	carriers := map[string]uuid.UUID{}
	numbers := make([]string, 0, len(p.invoices))
	for _, inv := range p.invoices {
		carrier := uuid.NullUUID{}
		if c := inv.Carrier; c != nil {
			hash := c.Hash()
			k := c.Type + ":" + hex.EncodeToString(hash)
			id, ok := carriers[k]
			if !ok {
				var err error
				id, err = q.UpsertInvoiceCarrier(ctx, db.UpsertInvoiceCarrierParams{UserID: user, Type: c.Type, BarcodeHash: hash, Name: c.Name})
				if err != nil {
					return err
				}
				carriers[k] = id
			}
			carrier = uuid.NullUUID{UUID: id, Valid: true}
		}
		items, err := json.Marshal(inv.Items)
		if err != nil {
			return err
		}
		err = q.UpsertInvoice(ctx, db.UpsertInvoiceParams{
			UserID: user, Number: inv.Number, Period: inv.Period, IssuedAt: inv.IssuedAt, IssuedOn: inv.Day(),
			Amount: inv.Amount, Currency: inv.Currency, Prize: inv.Prize,
			SellerTaxID: inv.Seller.TaxID, SellerName: inv.Seller.Name, SellerBrand: inv.Seller.Brand,
			CarrierID: carrier, Items: items,
		})
		if err != nil {
			return err
		}
		numbers = append(numbers, inv.Number)
	}
	if len(numbers) == 0 {
		return nil
	}
	_, err := q.DeleteInvoicesNotIn(ctx, db.DeleteInvoicesNotInParams{UserID: user, Period: p.period, Numbers: numbers})
	return err
}

// RunInvoiceSync fetches what is due every interval until ctx ends, and
// reminds owners of keys about to expire.
func (s *Service) RunInvoiceSync(ctx context.Context, interval time.Duration) {
	if s.invos == nil || !s.box.HasKey() {
		return
	}
	run := func() {
		if n, err := s.SyncDueInvoices(ctx); err != nil {
			if ctx.Err() == nil {
				slog.Error("fetch invoices", "err", err)
			}
		} else if n > 0 {
			slog.Info("fetched invoices", "users", n)
		}
		if err := s.RemindInvoiceKeys(ctx); err != nil && ctx.Err() == nil {
			slog.Error("remind of invoice keys", "err", err)
		}
	}
	run()
	t := time.NewTicker(interval)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			run()
		}
	}
}

// SyncDueInvoices fetches for every working source not fetched in the
// last 12 hours, and says for how many it did. One user's failure is kept
// on their source and does not stop the others.
func (s *Service) SyncDueInvoices(ctx context.Context) (int, error) {
	users, err := s.q.ListInvoiceSourcesDue(ctx, db.ListInvoiceSourcesDueParams{
		Today: s.today(), Before: s.now().Add(-invoiceSyncEvery),
	})
	if err != nil {
		return 0, err
	}
	n := 0
	for _, u := range users {
		if ctx.Err() != nil {
			return n, ctx.Err()
		}
		if err := s.syncInvoices(ctx, u); err != nil {
			slog.Warn("fetch a user's invoices", "user", u, "err", err)
			continue
		}
		n++
	}
	return n, nil
}

// RemindInvoiceKeys tells owners whose key expires within a week, once
// for each expiry day.
func (s *Service) RemindInvoiceKeys(ctx context.Context) error {
	today := s.today()
	rows, err := s.q.ListInvoiceSourcesExpiring(ctx, db.ListInvoiceSourcesExpiringParams{
		Today: today, Until: today.AddDate(0, 0, invoiceRemindDays),
	})
	if err != nil {
		return err
	}
	for _, r := range rows {
		s.notify(ctx, []uuid.UUID{r.UserID}, invoicesKind,
			fmt.Sprintf("你的發票存摺金鑰將在 %s 到期：請在 App 建立新的金鑰，再到 設定 → 發票 換上", r.ExpiresOn.Format("2006-01-02")))
		if err := s.q.MarkInvoiceSourceReminded(ctx, r.UserID); err != nil {
			return err
		}
	}
	return nil
}
