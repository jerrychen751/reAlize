package sample.events;

import java.time.Instant;
import java.util.Objects;
import java.util.UUID;

public class Event {
    public enum Type {
        START, DATA, FINISH, ERROR
    }

    public final String id;
    public final Type type;
    public final String payload;
    public final long tsMillis;

    public Event(Type type, String payload) {
        this(UUID.randomUUID().toString(), type, payload, Instant.now().toEpochMilli());
    }

    public Event(String id, Type type, String payload, long tsMillis) {
        this.id = id;
        this.type = type;
        this.payload = payload;
        this.tsMillis = tsMillis;
    }

    public boolean equals(Object o) {
        if (this == o)
            return true;
        if (!(o instanceof Event))
            return false;
        Event e = (Event) o;
        return Objects.equals(id, e.id);
    }

    public int hashCode() {
        return Objects.hash(id);
    }
}
