package sample.storage;

import sample.metrics.Metrics;
import sample.util.Sleep;

import java.io.BufferedWriter;
import java.io.File;
import java.io.FileWriter;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ConcurrentMap;

public class JournaledStore {
    private final Metrics metrics;
    private final ConcurrentMap<String, List<String>> inMemory = new ConcurrentHashMap<>();
    private final Path journalDir;

    public JournaledStore(Metrics metrics, Path dir) {
        this.metrics = metrics;
        this.journalDir = dir;
        try {
            Files.createDirectories(dir);
        } catch (IOException ignored) {
        }
    }

    public void append(String key, String value) {
        inMemory.compute(key, (k, list) -> {
            if (list == null)
                list = new ArrayList<>();
            list.add(value);
            return list;
        });
        Sleep.quietMillis(5);
        journal(key, value);
    }

    public List<String> readAll(String key) {
        return inMemory.getOrDefault(key, List.of());
    }

    private void journal(String key, String value) {
        metrics.counter("store.journal").increment();
        File f = journalDir.resolve(key + ".log").toFile();
        try (BufferedWriter w = new BufferedWriter(new FileWriter(f, true))) {
            w.write(value);
            w.newLine();
        } catch (IOException ignored) {
        }
    }
}
