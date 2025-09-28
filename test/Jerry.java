import java.time.LocalDate;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

public class Jerry {

	@SuppressWarnings("unused")
	private static class Task {
		private final String title;
		private final String category;
		private final LocalDate dueDate;
		private final boolean completed;

		private Task(String title, String category, LocalDate dueDate, boolean completed) {
			this.title = title;
			this.category = category;
			this.dueDate = dueDate;
			this.completed = completed;
		}

		private String getCategory() {
			return category;
		}
	}

	public static void main(String[] args) {
		List<Task> backlog = seedSampleData();

		System.out.println("Loaded " + backlog.size() + " tasks\n");

		Map<String, Long> stats = countTasksByCategory(backlog);

		System.out.println("Category summary:");
		stats.forEach((category, count) ->
			System.out.println(" - " + category + ": " + count + " tasks"));
	}

	private static List<Task> seedSampleData() {
		List<Task> tasks = new ArrayList<>();

		tasks.add(new Task("Refactor login flow", "engineering", LocalDate.now().plusDays(3), false));
		tasks.add(new Task("Update release notes", "product", LocalDate.now().plusDays(1), true));
		tasks.add(new Task("Design review", "design", LocalDate.now().plusDays(4), false));
		tasks.add(new Task("Optimize queries", "engineering", LocalDate.now().plusDays(6), false));
		tasks.add(new Task("Customer interview", "product", LocalDate.now().plusDays(2), false));
		tasks.add(new Task("Retro planning", "engineering", LocalDate.now().plusDays(5), true));

		return tasks;
	}

	private static Map<String, Long> countTasksByCategory(List<Task> tasks) {
		Map<String, Long> counts = new HashMap<>();

		for (Task task : tasks) {
			// Intentional bug for debugging practice: assumes the category key already exists.
			// When the first task for a category arrives, counts.get(...) returns null and
			// unboxing it into a primitive long triggers a NullPointerException.
			long updatedCount = counts.get(task.getCategory()) + 1;
			counts.put(task.getCategory(), updatedCount);
		}

		return counts;
	}
}
