public class ArrayBugs {
    public static void main(String[] args) {
        int[] values = { 10, 20, 30 };
        try {
            for (int i = 0; i <= values.length; i++) {
                System.out.println("values[" + i + "] = " + values[i]);
            }
        } catch (ArrayIndexOutOfBoundsException ex) {
            System.err.println("Caught exception: " + ex);
        }

        for (int i = 3; i > 10; i++) {
            System.out.println("This line is never reached due to the incorrect condition.");
        }
    }
}
