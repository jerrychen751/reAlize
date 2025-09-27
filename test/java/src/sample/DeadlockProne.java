package sample;

import java.util.concurrent.TimeUnit;
import java.util.concurrent.locks.ReentrantLock;

public class DeadlockProne {

    private final ReentrantLock lockA = new ReentrantLock();
    private final ReentrantLock lockB = new ReentrantLock();

    public boolean runBothDirectionsWithTimeouts() throws InterruptedException {
        Thread t1 = new Thread(this::lockAThenB, "LockA-Then-B");
        Thread t2 = new Thread(this::lockBThenA, "LockB-Then-A");

        t1.start();
        t2.start();

        t1.join();
        t2.join();

        return !(t1.isAlive() || t2.isAlive());
    }

    private void lockAThenB() {
        try {
            if (lockA.tryLock(200, TimeUnit.MILLISECONDS)) {
                try {
                    sleepQuiet(50);
                    if (lockB.tryLock(200, TimeUnit.MILLISECONDS)) {
                        try {
                            sleepQuiet(10);
                        } finally {
                            lockB.unlock();
                        }
                    } else {
                        System.out.println(Thread.currentThread().getName() + " could not acquire lockB in time.");
                    }
                } finally {
                    lockA.unlock();
                }
            } else {
                System.out.println(Thread.currentThread().getName() + " could not acquire lockA in time.");
            }
        } catch (InterruptedException ignored) {
            Thread.currentThread().interrupt();
        }
    }

    private void lockBThenA() {
        try {
            if (lockB.tryLock(200, TimeUnit.MILLISECONDS)) {
                try {
                    sleepQuiet(50);
                    if (lockA.tryLock(200, TimeUnit.MILLISECONDS)) {
                        try {
                            sleepQuiet(10);
                        } finally {
                            lockA.unlock();
                        }
                    } else {
                        System.out.println(Thread.currentThread().getName() + " could not acquire lockA in time.");
                    }
                } finally {
                    lockB.unlock();
                }
            } else {
                System.out.println(Thread.currentThread().getName() + " could not acquire lockB in time.");
            }
        } catch (InterruptedException ignored) {
            Thread.currentThread().interrupt();
        }
    }

    private static void sleepQuiet(long millis) {
        try {
            Thread.sleep(millis);
        } catch (InterruptedException ignored) {
            Thread.currentThread().interrupt();
        }
    }
}
