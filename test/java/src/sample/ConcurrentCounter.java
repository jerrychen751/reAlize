package sample;

public class ConcurrentCounter {

    private int value = 0;

    public void increment() {
        value++;
    }

    public synchronized void synchronizedIncrement() {
        value++;
    }

    public int get() {
        return value;
    }
}
