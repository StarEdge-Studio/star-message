package relay

import (
	"bytes"
	"encoding/base64"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func dummyCreateReq(graceSec int) CreateRoomRequest {
	kemPK := bytes.Repeat([]byte{0x42}, MLKEM1024PublicKeySize)
	xPK := bytes.Repeat([]byte{0x24}, X25519PublicKeySize)
	return CreateRoomRequest{
		AdminKemPK:    base64.RawURLEncoding.EncodeToString(kemPK),
		AdminX25519PK: base64.RawURLEncoding.EncodeToString(xPK),
		Config: RoomConfig{
			IdleTTLSeconds:         60,
			InviteTTLSeconds:       60,
			DisconnectGraceSeconds: graceSec,
			MaxFileSizeMB:          10,
		},
	}
}

func TestSingleUseInviteAtomicConcurrency(t *testing.T) {
	m := NewManager()
	defer m.DestroyAll("test_done")

	created, err := m.CreateRoom(dummyCreateReq(30))
	if err != nil {
		t.Fatalf("CreateRoom failed: %v", err)
	}

	const workers = 50
	var successCount atomic.Int32
	var wg sync.WaitGroup
	wg.Add(workers)
	for range workers {
		go func() {
			defer wg.Done()
			if _, err := m.ClaimInvite(created.InviteToken); err == nil {
				successCount.Add(1)
			}
		}()
	}
	wg.Wait()

	if got := successCount.Load(); got != 1 {
		t.Fatalf("expected strictly 1 claim success out of %d concurrent attempts, got %d", workers, got)
	}

	// Subsequent attempt must also fail.
	if _, err := m.ClaimInvite(created.InviteToken); err != ErrInviteNotFound {
		t.Fatalf("expected ErrInviteNotFound after burn, got %v", err)
	}
}

func TestDestroyRoomZeroizesSecretsAndRevokesInvite(t *testing.T) {
	m := NewManager()

	created, err := m.CreateRoom(dummyCreateReq(0))
	if err != nil {
		t.Fatalf("CreateRoom failed: %v", err)
	}

	m.mu.Lock()
	room := m.rooms[created.RoomID]
	m.mu.Unlock()
	if room == nil {
		t.Fatal("expected room in manager")
	}

	// Keep references to underlying secret backing arrays before destroy.
	room.mu.Lock()
	adminSecRef := room.adminWSSecret
	kemRef := room.adminKemPK
	room.mu.Unlock()

	if !m.DestroyRoom(created.RoomID, "admin_revoked") {
		t.Fatal("expected DestroyRoom to return true")
	}

	// Backing arrays must be completely zeroized.
	for i, b := range adminSecRef {
		if b != 0 {
			t.Fatalf("adminWSSecret byte %d was not zeroized: %x", i, b)
		}
	}
	for i, b := range kemRef {
		if b != 0 {
			t.Fatalf("adminKemPK byte %d was not zeroized: %x", i, b)
		}
	}

	// Invite must no longer be claimable.
	if _, err := m.ClaimInvite(created.InviteToken); err != ErrInviteNotFound {
		t.Fatalf("expected ErrInviteNotFound after room destroy, got %v", err)
	}

	if rooms := m.ListRooms(); len(rooms) != 0 {
		t.Fatalf("expected 0 active rooms, got %d", len(rooms))
	}
}

func TestIdleTimeoutAutoDestroysRoom(t *testing.T) {
	m := NewManager()
	defer m.DestroyAll("cleanup")

	created, err := m.CreateRoom(dummyCreateReq(30))
	if err != nil {
		t.Fatalf("CreateRoom failed: %v", err)
	}

	// Shorten the room's idle timer to 60ms to verify automatic idle destruction deterministically.
	m.mu.Lock()
	room := m.rooms[created.RoomID]
	m.mu.Unlock()
	room.mu.Lock()
	room.resetIdleTimerLocked(m, 60*time.Millisecond)
	room.mu.Unlock()

	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if len(m.ListRooms()) == 0 {
			break
		}
		time.Sleep(15 * time.Millisecond)
	}
	if len(m.ListRooms()) != 0 {
		t.Fatal("expected room to be auto-destroyed after idle timeout")
	}
	if _, err := m.ClaimInvite(created.InviteToken); err != ErrInviteNotFound {
		t.Fatalf("expected invite to be invalidated on idle timeout, got %v", err)
	}
}
