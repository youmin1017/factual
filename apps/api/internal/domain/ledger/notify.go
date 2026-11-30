package ledger

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"

	"factual/apps/api/internal/api"
	"factual/apps/api/internal/domain/ledger/internal/db"
	"factual/apps/api/internal/shared/apperr"
	"factual/apps/api/internal/shared/events"
	"factual/apps/api/internal/shared/reqctx"
)

// Notifications (M15): what one user does reaches the others it concerns:
// kept to read again (GET /notifications, the newest 200 each), and while
// they have the app open as server-sent events (GET /events). The data is
// in the database already; a notification only says something changed, and
// the app shows it and loads again.

// keepAlive is how often an idle stream says it is still there.
const keepAlive = 25 * time.Second

// SetEvents gives the service the broker it publishes to (nil: none).
func (s *Service) SetEvents(b *events.Broker) { s.events = b }

func (h *Handlers) StreamEvents(ctx context.Context, _ api.StreamEventsRequestObject) (api.StreamEventsResponseObject, error) {
	if h.s.events == nil {
		return nil, apperr.New(http.StatusServiceUnavailable, "unavailable", "notifications are not available")
	}
	ch, cancel := h.s.events.Subscribe(reqctx.Caller(ctx).UserID)
	return eventStream{ctx: ctx, events: ch, cancel: cancel}, nil
}

// eventStream writes a user's events until they leave.
type eventStream struct {
	ctx    context.Context
	events <-chan events.Event
	cancel func()
}

func (e eventStream) VisitStreamEventsResponse(w http.ResponseWriter) error {
	defer e.cancel()
	h := w.Header()
	h.Set("Content-Type", "text/event-stream")
	h.Set("Cache-Control", "no-store")
	h.Set("X-Accel-Buffering", "no") // a proxy in front must not hold it back
	w.WriteHeader(http.StatusOK)
	flush := func() {
		if f, ok := w.(http.Flusher); ok {
			f.Flush()
		}
	}
	if _, err := fmt.Fprint(w, ": connected\n\n"); err != nil {
		return nil
	}
	flush()
	tick := time.NewTicker(keepAlive)
	defer tick.Stop()
	for {
		select {
		case <-e.ctx.Done():
			return nil
		case <-tick.C:
			if _, err := fmt.Fprint(w, ": still here\n\n"); err != nil {
				return nil
			}
		case ev, ok := <-e.events:
			if !ok {
				return nil
			}
			data, err := json.Marshal(ev)
			if err != nil {
				return err
			}
			if _, err := fmt.Fprintf(w, "data: %s\n\n", data); err != nil {
				return nil
			}
		}
		flush()
	}
}

// notify keeps a notification for each user and sends it to those who
// have the app open; a notification that cannot be kept is still sent.
func (s *Service) notify(ctx context.Context, users []uuid.UUID, kind, text string) {
	for _, u := range users {
		if err := s.q.CreateNotification(ctx, db.CreateNotificationParams{UserID: u, Kind: kind, Text: text}); err != nil {
			slog.Warn("keep a notification", "user", u, "err", err)
		} else if err := s.q.PruneNotifications(ctx, u); err != nil {
			slog.Warn("prune notifications", "user", u, "err", err)
		}
		s.events.Publish(u, events.Event{Kind: kind, Text: text})
	}
}

func (h *Handlers) ListNotifications(ctx context.Context, _ api.ListNotificationsRequestObject) (api.ListNotificationsResponseObject, error) {
	caller := reqctx.Caller(ctx).UserID
	rows, err := h.s.q.ListNotifications(ctx, caller)
	if err != nil {
		return nil, err
	}
	unread, err := h.s.q.CountUnreadNotifications(ctx, caller)
	if err != nil {
		return nil, err
	}
	out := api.ListNotifications200JSONResponse{Items: make([]api.Notification, 0, len(rows)), Unread: unread}
	for _, r := range rows {
		out.Items = append(out.Items, api.Notification{
			Id: r.ID, Kind: api.NotificationKind(r.Kind), Text: r.Text, CreatedAt: r.CreatedAt, Read: r.Read,
		})
	}
	return out, nil
}

func (h *Handlers) MarkNotificationsRead(ctx context.Context, _ api.MarkNotificationsReadRequestObject) (api.MarkNotificationsReadResponseObject, error) {
	if err := h.s.q.MarkNotificationsRead(ctx, reqctx.Caller(ctx).UserID); err != nil {
		return nil, err
	}
	return api.MarkNotificationsRead204Response{}, nil
}

// expensesText says what a batch of shared expenses did, for the others in it.
func expensesText(by, where string, saved []string, deleted int) string {
	var parts []string
	if len(saved) > 0 {
		names := saved
		if len(names) > 3 {
			names = append(names[:3:3], fmt.Sprintf("等 %d 筆", len(saved)))
		}
		parts = append(parts, "記了或改了"+strings.Join(names, "、"))
	}
	if deleted > 0 {
		parts = append(parts, fmt.Sprintf("刪了 %d 筆", deleted))
	}
	return fmt.Sprintf("%s 在%s%s", by, where, strings.Join(parts, "，"))
}
