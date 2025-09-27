package sample.metrics;

import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;

public class Timer {
    private final AtomicLong count = new AtomicLong();
    private final AtomicLong totalNanos = new AtomicLong();

    public Context start() {
        return new Context(this);
    }

    public void record(long duration, TimeUnit unit) {
        count.incrementAndGet();
        totalNanos.addAndGet(unit.toNanos(duration));
    }

    public long getCount() {
        return count.get();
    }

    public long getTotalMillis() {
        return TimeUnit.NANOSECONDS.toMillis(totalNanos.get());
    }

    public static class Context implements AutoCloseable {
        private final Timer timer;
        private final long start = System.nanoTime();

        private Context(Timer timer) {
            this.timer = timer;
        }

        public void close() {
            long duration = System.nanoTime() - start;
            timer.record(duration, TimeUnit.NANOSECONDS);
        }
    }
}
