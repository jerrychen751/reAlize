package sample.pipeline;

import sample.cache.SegmentedLruCache;
import sample.config.Config;
import sample.events.Event;
import sample.events.EventBus;
import sample.metrics.Metrics;
import sample.net.CircuitBreaker;
import sample.net.HttpClient;
import sample.storage.JournaledStore;

import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.stream.Collectors;

public class Pipeline implements AutoCloseable {
    private final Metrics metrics;
    private final EventBus bus;
    private final SegmentedLruCache<String, String> cache;
    private final HttpClient http;
    private final CircuitBreaker breaker;
    private final JournaledStore store;
    private final ExecutorService pool;

    public Pipeline(Metrics metrics, EventBus bus) {
        this.metrics = metrics;
        this.bus = bus;
        int segments = Config.getInstance().getCacheSegments();
        int cap = Config.getInstance().getCacheMaxEntriesPerSegment();
        long ttlMs = Config.getInstance().getCacheTtlMillis();
        this.cache = new SegmentedLruCache<>(segments, cap, ttlMs);
        this.http = new HttpClient(metrics);
        this.breaker = new CircuitBreaker(metrics);
        this.store = new JournaledStore(metrics, Path.of("./test/java/out/journal"));
        this.pool = Executors.newFixedThreadPool(Config.getInstance().getPipelineConcurrency());
    }

    public List<String> run(List<String> urls) {
        bus.publish(new Event(Event.Type.START, "pipeline:start:" + urls.size()));
        List<CompletableFuture<String>> futures = new ArrayList<>();
        for (String url : urls)
            futures.add(CompletableFuture.supplyAsync(() -> process(url), pool));
        List<String> results = futures.stream().map(CompletableFuture::join).collect(Collectors.toList());
        bus.publish(new Event(Event.Type.FINISH, "pipeline:finish:" + results.size()));
        return results;
    }

    private String process(String url) {
        String key = "url:" + url;
        String cached = cache.get(key);
        if (cached != null) {
            metrics.counter("pipeline.cache.hit").increment();
            bus.publish(new Event(Event.Type.DATA, "cache-hit:" + key));
            return cached;
        }
        metrics.counter("pipeline.cache.miss").increment();
        bus.publish(new Event(Event.Type.DATA, "cache-miss:" + key));
        String body;
        if (!breaker.allowRequest()) {
            metrics.counter("pipeline.circuit.blocked").increment();
            body = "CB-OPEN";
        } else {
            try {
                body = http.get(url);
                breaker.onSuccess();
            } catch (RuntimeException e) {
                breaker.onFailure();
                body = "ERR:" + e.getMessage();
            }
        }
        cache.put(key, body);
        store.append(key, body);
        return body;
    }

    public void close() {
        pool.shutdown();
    }
}
