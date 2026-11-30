package events

import (
	"testing"

	"github.com/google/uuid"
)

func TestBrokerHandsEventsToTheirUser(t *testing.T) {
	b := New()
	ming, hua := uuid.New(), uuid.New()
	first, cancelFirst := b.Subscribe(ming)
	second, cancelSecond := b.Subscribe(ming)
	other, cancelOther := b.Subscribe(hua)
	defer cancelOther()

	b.Publish(ming, Event{Kind: "expenses", Text: "阿華 記了「晚餐」"})
	for _, ch := range []<-chan Event{first, second} {
		if e := <-ch; e.Text != "阿華 記了「晚餐」" {
			t.Fatalf("event = %+v", e)
		}
	}
	select {
	case e := <-other:
		t.Fatalf("another user got %+v", e)
	default:
	}

	// A closed connection gets nothing more; closing twice is harmless.
	cancelFirst()
	cancelFirst()
	if _, open := <-first; open {
		t.Fatal("a cancelled connection is still open")
	}
	b.Publish(ming, Event{Kind: "expenses", Text: "again"})
	if e := <-second; e.Text != "again" {
		t.Fatalf("event = %+v", e)
	}
	cancelSecond()

	// A full connection drops events instead of blocking the sender.
	slow, cancelSlow := b.Subscribe(hua)
	defer cancelSlow()
	for range 100 {
		b.Publish(hua, Event{Kind: "expenses"})
	}
	if len(slow) != cap(slow) {
		t.Fatalf("queued %d of %d", len(slow), cap(slow))
	}
	var nilBroker *Broker
	nilBroker.Publish(hua, Event{}) // no broker: nothing happens
}
