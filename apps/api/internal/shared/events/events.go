// Package events passes what one user does to the others it concerns while
// they have the app open (M15): a shared expense someone else recorded,
// changed or deleted, a friend request, a group invite. It lives in this
// process only; nothing is kept, and a user who is not connected misses
// nothing they would not see on their next visit (the data itself is in the
// database; transactions wait for review there).
package events

import (
	"sync"

	"github.com/google/uuid"
)

// Event is one message to a user.
type Event struct {
	// Kind is expenses, friend_request, friend_accepted or group_invite.
	Kind string `json:"kind"`
	// Text says what happened, to show (zh-TW).
	Text string `json:"text"`
}

// Broker hands events to the connections of their users.
type Broker struct {
	mu   sync.Mutex
	subs map[uuid.UUID]map[chan Event]struct{}
}

// New returns an empty broker.
func New() *Broker { return &Broker{subs: map[uuid.UUID]map[chan Event]struct{}{}} }

// Subscribe opens a connection of the user's; cancel closes it.
func (b *Broker) Subscribe(user uuid.UUID) (events <-chan Event, cancel func()) {
	ch := make(chan Event, 16)
	b.mu.Lock()
	if b.subs[user] == nil {
		b.subs[user] = map[chan Event]struct{}{}
	}
	b.subs[user][ch] = struct{}{}
	b.mu.Unlock()
	return ch, func() {
		b.mu.Lock()
		defer b.mu.Unlock()
		if _, ok := b.subs[user][ch]; ok {
			delete(b.subs[user], ch)
			if len(b.subs[user]) == 0 {
				delete(b.subs, user)
			}
			close(ch)
		}
	}
}

// Publish hands an event to every connection of the user; a connection too
// slow to take it misses it rather than holding the sender up.
func (b *Broker) Publish(user uuid.UUID, e Event) {
	if b == nil {
		return
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	for ch := range b.subs[user] {
		select {
		case ch <- e:
		default:
		}
	}
}
