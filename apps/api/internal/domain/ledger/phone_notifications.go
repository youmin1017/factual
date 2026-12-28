package ledger

// Notifications a user's phone sends (ADR-242): MacroDroid, or an iPhone's
// Shortcuts, posts what a bank or a payment app shows, with a token that can
// do only that (ADR-241), and the connector reads them to record
// transactions. They are the user's, not a budget's: one is recorded by
// saving a transaction with its id, in whichever budget, and waits again
// when that transaction is deleted.

import (
	"cmp"
	"context"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"
	openapi_types "github.com/oapi-codegen/runtime/types"

	"factual/apps/api/internal/api"
	"factual/apps/api/internal/domain/ledger/internal/db"
	"factual/apps/api/internal/shared/apperr"
	"factual/apps/api/internal/shared/reqctx"
)

const (
	// phoneRepeat is how soon the same notification again is a repeat: an
	// app updating it, or the phone trying again.
	phoneRepeat = 2 * time.Minute
	// phoneKept is how long notifications are kept.
	phoneKept = 90 * 24 * time.Hour
	// phoneListed is how many are listed when the caller names no limit.
	phoneListed = 50
)

// phoneText is a notification sent as plain text: the app on the first
// line, the title on the second, the rest the text. Nothing is escaped, so
// any character may come; one line alone is the text.
func phoneText(body string) api.PhoneNotificationInput {
	body = strings.ReplaceAll(body, "\r\n", "\n")
	app, rest, more := strings.Cut(body, "\n")
	if !more {
		return api.PhoneNotificationInput{Text: &body}
	}
	title, text, _ := strings.Cut(rest, "\n")
	return api.PhoneNotificationInput{App: &app, Title: &title, Text: &text}
}

// phoneJSON is a JSON body with the fields named as a phone's keyboard wrote
// them, `Text` or `text `, taken for the ones they are.
func phoneJSON(in api.PhoneNotificationInput) api.PhoneNotificationInput {
	for name, value := range in.AdditionalProperties {
		s, ok := value.(string)
		if !ok {
			continue
		}
		switch strings.ToLower(strings.TrimSpace(name)) {
		case "app":
			in.App = cmp.Or(in.App, &s)
		case "title":
			in.Title = cmp.Or(in.Title, &s)
		case "text":
			in.Text = cmp.Or(in.Text, &s)
		}
	}
	return in
}

// phoneField is a field as it is kept: trimmed, without what PostgreSQL
// cannot store.
func phoneField(s *string) string {
	if s == nil {
		return ""
	}
	return strings.TrimSpace(strings.ReplaceAll(strings.ToValidUTF8(*s, "�"), "\x00", ""))
}

func (h *Handlers) SendPhoneNotification(ctx context.Context, req api.SendPhoneNotificationRequestObject) (api.SendPhoneNotificationResponseObject, error) {
	var in api.PhoneNotificationInput
	switch {
	case req.JSONBody != nil:
		in = phoneJSON(*req.JSONBody)
	case req.TextBody != nil:
		in = phoneText(*req.TextBody)
	}
	app, title, text := phoneField(in.App), phoneField(in.Title), phoneField(in.Text)
	if title == "" && text == "" {
		return nil, apperr.New(http.StatusBadRequest, "notification_empty", "the notification has neither a title nor a text")
	}
	me := reqctx.Caller(ctx).UserID
	now := h.s.now().UTC()
	var out api.PhoneNotificationReceipt
	err := h.s.inTx(ctx, func(q *db.Queries) error {
		if err := q.LockPhoneNotifications(ctx, me); err != nil {
			return err
		}
		again, err := q.RepeatPhoneNotification(ctx, db.RepeatPhoneNotificationParams{
			UserID: me, App: app, Title: title, Text: text, Since: now.Add(-phoneRepeat),
		})
		if err == nil {
			out = api.PhoneNotificationReceipt{Id: again.ID, ReceivedAt: again.ReceivedAt, Times: again.Times}
			return nil
		}
		if !isNoRows(err) {
			return err
		}
		made, err := q.CreatePhoneNotification(ctx, db.CreatePhoneNotificationParams{
			UserID: me, App: app, Title: title, Text: text, ReceivedAt: now,
		})
		if err != nil {
			return err
		}
		out = api.PhoneNotificationReceipt{Id: made.ID, ReceivedAt: made.ReceivedAt, Times: made.Times}
		return q.PrunePhoneNotifications(ctx, db.PrunePhoneNotificationsParams{UserID: me, Before: now.Add(-phoneKept)})
	})
	if err != nil {
		return nil, err
	}
	return api.SendPhoneNotification200JSONResponse(out), nil
}

func (h *Handlers) ListPhoneNotifications(ctx context.Context, req api.ListPhoneNotificationsRequestObject) (api.ListPhoneNotificationsResponseObject, error) {
	me := reqctx.Caller(ctx).UserID
	p := db.ListPhoneNotificationsParams{UserID: me, Show: string(api.PhoneNotificationStatusWaiting), AtMost: phoneListed}
	if req.Params.Show != nil {
		p.Show = string(*req.Params.Show)
	}
	if req.Params.Contains != nil {
		p.Contains = strings.TrimSpace(*req.Params.Contains)
	}
	if req.Params.Before != nil {
		p.Before = pgtype.Timestamptz{Time: *req.Params.Before, Valid: true}
	}
	if req.Params.Limit != nil {
		p.AtMost = *req.Params.Limit
	}
	rows, err := h.s.q.ListPhoneNotifications(ctx, p)
	if err != nil {
		return nil, err
	}
	waiting, err := h.s.q.CountWaitingPhoneNotifications(ctx, me)
	if err != nil {
		return nil, err
	}
	out := api.PhoneNotifications{Items: make([]api.PhoneNotification, 0, len(rows)), Waiting: waiting}
	for _, r := range rows {
		n := api.PhoneNotification{
			Id: r.ID, App: r.App, Title: r.Title, Text: r.Text, ReceivedAt: r.ReceivedAt, Times: r.Times,
			Status: api.PhoneNotificationStatusWaiting, TransactionId: idPtr(r.TransactionID), BudgetId: idPtr(r.BudgetID),
		}
		switch {
		case r.TransactionID.Valid:
			n.Status = api.PhoneNotificationStatusRecorded
		case r.Dismissed:
			n.Status = api.PhoneNotificationStatusDismissed
		}
		if r.BudgetID.Valid {
			n.Transaction = &api.PhoneNotificationTransaction{
				Date: openapi_types.Date{Time: r.Date.Time}, Payee: r.Payee, AccountId: r.AccountID, Amount: r.Amount,
			}
		}
		out.Items = append(out.Items, n)
	}
	return api.ListPhoneNotifications200JSONResponse(out), nil
}

// SavePhoneNotifications dismisses notifications and brings them back, all
// or nothing.
func (h *Handlers) SavePhoneNotifications(ctx context.Context, req api.SavePhoneNotificationsRequestObject) (api.SavePhoneNotificationsResponseObject, error) {
	me := reqctx.Caller(ctx).UserID
	b := req.Body
	recordedOn, err := h.s.phoneRefs(ctx, me, slices.Concat(b.Dismiss, b.Restore))
	if err != nil {
		return nil, err
	}
	var probs problems
	seen := map[uuid.UUID]bool{}
	check := func(id uuid.UUID, dismiss bool) {
		on, mine := recordedOn[id]
		switch {
		case seen[id]:
			probs.add(id, "", "duplicate_id", "the notification appears twice in the batch")
		case !mine:
			probs.add(id, "", "not_found", "notification not found")
		case dismiss && on.Valid:
			probs.add(id, "", "notification_recorded", "the notification is recorded on a transaction")
		}
		seen[id] = true
	}
	for _, id := range b.Dismiss {
		check(id, true)
	}
	for _, id := range b.Restore {
		check(id, false)
	}
	if len(probs) > 0 {
		return api.SavePhoneNotifications422JSONResponse{Errors: probs}, nil
	}
	err = h.s.inTx(ctx, func(q *db.Queries) error {
		if len(b.Dismiss) > 0 {
			err := q.DismissPhoneNotifications(ctx, db.DismissPhoneNotificationsParams{UserID: me, Ids: b.Dismiss, At: h.s.now().UTC()})
			if err != nil {
				return err
			}
		}
		if len(b.Restore) > 0 {
			return q.RestorePhoneNotifications(ctx, db.RestorePhoneNotificationsParams{UserID: me, Ids: b.Restore})
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return api.SavePhoneNotifications204Response{}, nil
}

// phoneRefs are the user's own notifications among the ids, with the
// transaction each is recorded on.
func (s *Service) phoneRefs(ctx context.Context, user uuid.UUID, ids []uuid.UUID) (map[uuid.UUID]uuid.NullUUID, error) {
	out := map[uuid.UUID]uuid.NullUUID{}
	if len(ids) == 0 {
		return out, nil
	}
	rows, err := s.q.ListPhoneNotificationRefs(ctx, db.ListPhoneNotificationRefsParams{UserID: user, Ids: ids})
	if err != nil {
		return nil, err
	}
	for _, r := range rows {
		out[r.ID] = r.TransactionID
	}
	return out, nil
}

// checkPhoneNotifications finds what is wrong with the notifications the
// batch's transactions are recorded from: each is the caller's, on one
// transaction of the batch, and not on another one that stays.
func (s *Service) checkPhoneNotifications(ctx context.Context, user uuid.UUID, b *api.TransactionBatch, probs *problems) error {
	var ids []uuid.UUID
	for _, u := range b.Upserts {
		if u.PhoneNotificationIds != nil {
			ids = append(ids, *u.PhoneNotificationIds...)
		}
	}
	recordedOn, err := s.phoneRefs(ctx, user, ids)
	if err != nil {
		return err
	}
	usedBy := map[uuid.UUID]uuid.UUID{}
	for _, u := range b.Upserts {
		if u.PhoneNotificationIds == nil {
			continue
		}
		for _, id := range *u.PhoneNotificationIds {
			on, mine := recordedOn[id]
			other, used := usedBy[id]
			usedBy[id] = u.Id
			if !mine {
				probs.add(u.Id, "phoneNotification", "notification_not_found", "no such phone notification")
				continue
			}
			taken := on.Valid && on.UUID != u.Id && !slices.Contains(b.Deletes, on.UUID)
			if taken || (used && other != u.Id) {
				probs.add(u.Id, "phoneNotification", "notification_recorded", "the phone notification is recorded on another transaction")
			}
		}
	}
	return nil
}

// recordPhoneNotifications puts the notifications on the transaction saved
// from them.
func recordPhoneNotifications(ctx context.Context, q *db.Queries, user uuid.UUID, u api.TransactionInput) error {
	if u.PhoneNotificationIds == nil || len(*u.PhoneNotificationIds) == 0 {
		return nil
	}
	ids := slices.Clone(*u.PhoneNotificationIds)
	slices.SortFunc(ids, func(a, b uuid.UUID) int { return strings.Compare(a.String(), b.String()) })
	ids = slices.Compact(ids)
	n, err := q.RecordPhoneNotifications(ctx, db.RecordPhoneNotificationsParams{UserID: user, Ids: ids, TransactionID: u.Id})
	if err != nil {
		return err
	}
	if n != int64(len(ids)) {
		// Another save took one meanwhile.
		return apperr.New(http.StatusConflict, "notification_recorded", "a phone notification was just recorded on another transaction")
	}
	return nil
}
