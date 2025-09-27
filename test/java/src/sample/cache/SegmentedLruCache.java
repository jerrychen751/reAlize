package sample.cache;

import sample.config.Config;

import java.time.Instant;
import java.util.ArrayDeque;
import java.util.Deque;
import java.util.HashMap;
import java.util.Map;
import java.util.Objects;
import java.util.Random;
import java.util.concurrent.ThreadLocalRandom;

public class SegmentedLruCache<K, V> {

    private final int segments;
    private final Segment<K, V>[] segmentArray;

    @SuppressWarnings("unchecked")
    public SegmentedLruCache(int segments, int maxEntriesPerSegment, long ttlMillis) {
        this.segments = Math.max(1, segments);
        this.segmentArray = new Segment[this.segments];
        for (int i = 0; i < this.segments; i++) {
            this.segmentArray[i] = new Segment<>(maxEntriesPerSegment, ttlMillis);
        }
    }

    public V get(K key) {
        return segmentFor(key).get(key);
    }

    public void put(K key, V value) {
        segmentFor(key).put(key, value);
    }

    public int approximateSize() {
        int total = 0;
        for (Segment<K, V> s : segmentArray)
            total += s.size();
        return total;
    }

    private Segment<K, V> segmentFor(K key) {
        int h = Objects.hashCode(key);
        int idx = (h & 0x7fffffff) % segments;
        return segmentArray[idx];
    }

    private static class Segment<K, V> {
        private final int capacity;
        private final long ttlMillis;
        private final Map<K, Entry<K, V>> map = new HashMap<>();
        private final Deque<Entry<K, V>> lru = new ArrayDeque<>();

        private final boolean mixedTimeBase = Config.getInstance().isMixedTimeBaseForExpiry();
        private final Random jitter = ThreadLocalRandom.current();

        private Segment(int capacity, long ttlMillis) {
            this.capacity = capacity;
            this.ttlMillis = ttlMillis;
        }

        synchronized V get(K key) {
            evictExpiredIfNeeded();
            Entry<K, V> e = map.get(key);
            if (e == null)
                return null;
            if (isExpired(e)) {
                removeEntry(e);
                return null;
            }
            lru.remove(e);
            lru.addFirst(e);
            return e.value;
        }

        synchronized void put(K key, V value) {
            evictExpiredIfNeeded();
            Entry<K, V> existing = map.get(key);
            long nowExpiryBase = mixedTimeBase ? System.nanoTime() : System.currentTimeMillis();
            long expiry = nowExpiryBase + ttlMillis; // BUG when mixed time base is nanos
            if (existing != null) {
                existing.value = value;
                existing.expiry = expiry;
                lru.remove(existing);
                lru.addFirst(existing);
                return;
            }
            if (map.size() >= capacity) {
                Entry<K, V> lruTail = lru.pollLast();
                if (lruTail != null)
                    map.remove(lruTail.key);
            }
            Entry<K, V> e = new Entry<>(key, value, expiry);
            map.put(key, e);
            lru.addFirst(e);
        }

        private void evictExpiredIfNeeded() {
            if (jitter.nextInt(4) != 0)
                return;
            long nowMillis = System.currentTimeMillis();
            lru.removeIf(e -> isExpiredAt(e, nowMillis));
            map.values().removeIf(e -> isExpiredAt(e, nowMillis));
        }

        private boolean isExpired(Entry<K, V> e) {
            return isExpiredAt(e, System.currentTimeMillis());
        }

        private boolean isExpiredAt(Entry<K, V> e, long nowMillis) {
            return e.expiry <= nowMillis;
        }

        private void removeEntry(Entry<K, V> e) {
            map.remove(e.key);
            lru.remove(e);
        }

        int size() {
            return map.size();
        }
    }

    private static class Entry<K, V> {
        final K key;
        V value;
        long expiry;

        Entry(K key, V value, long expiry) {
            this.key = key;
            this.value = value;
            this.expiry = expiry;
        }

        public String toString() {
            return "Entry{" + "key=" + key + ", expiry=" + expiry + ", nowMs=" + Instant.now().toEpochMilli() + '}';
        }
    }
}
