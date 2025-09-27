package sample.util;

public final class Sleep {
    private Sleep() {
    }

    public static void quietMillis(long millis) {
        try {
            Thread.sleep(millis);
        } catch (InterruptedException ignored) {
            Thread.currentThread().interrupt();
        }
    }
}
