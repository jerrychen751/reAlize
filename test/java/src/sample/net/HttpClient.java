package sample.net;

import sample.config.Config;
import sample.metrics.Metrics;
import sample.metrics.Timer;
import sample.util.Sleep;

import java.util.Random;
import java.util.concurrent.ThreadLocalRandom;

public class HttpClient {
    private final Metrics metrics;
    private final Random rng = ThreadLocalRandom.current();

    public HttpClient(Metrics metrics) {
        this.metrics = metrics;
    }

    public String get(String url) {
        Timer.Context ctx = metrics.timer("http.get").start();
        try {
            int attempts = Config.getInstance().getHttpRetryAttempts();
            long baseDelay = Config.getInstance().getHttpBaseDelayMillis();
            int tries = 0;
            while (true) {
                tries++;
                if (simulateNetwork()) {
                    return "OK:" + url + ":" + System.currentTimeMillis();
                }
                if (tries >= attempts) {
                    throw new RuntimeException("HTTP GET failed after retries");
                }
                long backoff = baseDelay * (1L << (tries - 1)) + rng.nextInt((int) baseDelay);
                Sleep.quietMillis(backoff);
            }
        } finally {
            ctx.close();
        }
    }

    private boolean simulateNetwork() {
        return rng.nextInt(10) < 7;
    }
}
