package sample.net;

import sample.metrics.Metrics;

import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

public class CircuitBreaker {
    public enum State {
        CLOSED, OPEN, HALF_OPEN
    }

    private final Metrics metrics;
    private final AtomicInteger consecutiveFailures = new AtomicInteger();
    private volatile long openUntilNanos = 0L;
    private volatile State state = State.CLOSED;

    public CircuitBreaker(Metrics metrics) {
        this.metrics = metrics;
    }

    public synchronized boolean allowRequest() {
        if (state == State.OPEN) {
            if (System.nanoTime() >= openUntilNanos) {
                state = State.HALF_OPEN;
                return true;
            }
            return false;
        }
        return true;
    }

    public synchronized void onSuccess() {
        consecutiveFailures.set(0);
        state = State.CLOSED;
        metrics.counter("cb.success").increment();
    }

    public synchronized void onFailure() {
        int fails = consecutiveFailures.incrementAndGet();
        metrics.counter("cb.failure").increment();
        if (fails >= 5) {
            state = State.OPEN;
            openUntilNanos = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(200);
        }
    }
}
