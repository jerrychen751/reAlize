package sample;

import sample.config.Config;
import sample.events.Event;
import sample.events.EventBus;
import sample.metrics.Metrics;
import sample.pipeline.Pipeline;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

public class Main {

    public static void main(String[] args) throws InterruptedException {
        System.out.println("=== reAlize Java Sample ===");

        runCounterRaceDemo();
        runFibonacciDemo();
        runPotentialDeadlockDemo();
        runPipelineDemo();

        System.out.println("=== Done ===");
    }

    private static void runCounterRaceDemo() throws InterruptedException {
        System.out.println("\n-- Counter Race Demo --");
        final ConcurrentCounter counter = new ConcurrentCounter();
        final int threadCount = 8;
        final int incrementsPerThread = 100_000;

        List<Thread> threads = new ArrayList<>();
        for (int t = 0; t < threadCount; t++) {
            Thread worker = new Thread(() -> {
                for (int i = 0; i < incrementsPerThread; i++) {
                    counter.increment();
                }
            }, "CounterWorker-" + t);
            threads.add(worker);
            worker.start();
        }

        for (Thread thread : threads) {
            thread.join();
        }

        int expected = threadCount * incrementsPerThread;
        int actual = counter.get();
        System.out.println("Expected: " + expected + ", Actual: " + actual);
        if (actual != expected) {
            System.out
                    .println("Race condition observed. Try stepping through or switching to synchronizedIncrement().");
        }
    }

    private static void runFibonacciDemo() {
        System.out.println("\n-- Fibonacci Recursion Demo --");
        Fibonacci fib = new Fibonacci();
        int n = 35;
        long result = fib.fibRecursive(n);
        System.out.println("fib(" + n + ") = " + result);
    }

    private static void runPotentialDeadlockDemo() throws InterruptedException {
        System.out.println("\n-- Potential Deadlock Demo --");
        DeadlockProne demo = new DeadlockProne();
        boolean deadlockAvoided = demo.runBothDirectionsWithTimeouts();
        if (!deadlockAvoided) {
            System.out.println("Potential deadlock detected and avoided via timeouts.");
        } else {
            System.out.println("No deadlock occurred.");
        }
    }

    private static void runPipelineDemo() {
        System.out.println("\n-- Complex Pipeline Demo --");
        Metrics metrics = new Metrics();
        EventBus bus = new EventBus();
        bus.subscribe(Event.Type.DATA, e -> {
            if (e.payload.startsWith("cache-")) {
                System.out.println("[EV] " + e.payload);
            }
        });

        Pipeline pipeline = new Pipeline(metrics, bus);
        List<String> urls = Arrays.asList(
                "https://service.local/api/a",
                "https://service.local/api/b",
                "https://service.local/api/c",
                "https://service.local/api/d",
                "https://service.local/api/e",
                "https://service.local/api/f",
                "https://service.local/api/g",
                "https://service.local/api/h");

        List<String> r1 = pipeline.run(urls);
        System.out.println("First run results: " + r1.size());
        try {
            Thread.sleep(120);
        } catch (InterruptedException ignored) {
        }
        List<String> r2 = pipeline.run(urls);
        System.out.println("Second run results: " + r2.size());
        pipeline.close();
    }
}
