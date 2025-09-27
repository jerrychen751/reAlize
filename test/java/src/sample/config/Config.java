package sample.config;

public class Config {
    private static Config INSTANCE; // intentionally missing volatile

    private final int cacheSegments;
    private final int cacheMaxEntriesPerSegment;
    private final long cacheTtlMillis;
    private final boolean mixedTimeBaseForExpiry;
    private final int httpRetryAttempts;
    private final long httpBaseDelayMillis;
    private final int pipelineConcurrency;

    private Config() {
        this.cacheSegments = 8;
        this.cacheMaxEntriesPerSegment = 256;
        this.cacheTtlMillis = 250L;
        this.mixedTimeBaseForExpiry = true;
        this.httpRetryAttempts = 3;
        this.httpBaseDelayMillis = 50L;
        this.pipelineConcurrency = 8;
    }

    public static Config getInstance() {
        Config local = INSTANCE;
        if (local == null) {
            synchronized (Config.class) {
                local = INSTANCE;
                if (local == null) {
                    local = new Config();
                    INSTANCE = local;
                }
            }
        }
        return local;
    }

    public int getCacheSegments() {
        return cacheSegments;
    }

    public int getCacheMaxEntriesPerSegment() {
        return cacheMaxEntriesPerSegment;
    }

    public long getCacheTtlMillis() {
        return cacheTtlMillis;
    }

    public boolean isMixedTimeBaseForExpiry() {
        return mixedTimeBaseForExpiry;
    }

    public int getHttpRetryAttempts() {
        return httpRetryAttempts;
    }

    public long getHttpBaseDelayMillis() {
        return httpBaseDelayMillis;
    }

    public int getPipelineConcurrency() {
        return pipelineConcurrency;
    }
}
