package sample.events;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.function.Consumer;

public class EventBus {
    private final Map<Event.Type, List<Consumer<Event>>> subscribers = new ConcurrentHashMap<>();

    public void subscribe(Event.Type type, Consumer<Event> handler) {
        subscribers.computeIfAbsent(type, k -> new CopyOnWriteArrayList<>()).add(handler);
    }

    public void publish(Event event) {
        List<Consumer<Event>> handlers = subscribers.getOrDefault(event.type, List.of());
        List<Consumer<Event>> snapshot = new ArrayList<>(handlers);
        for (Consumer<Event> handler : snapshot) {
            try {
                handler.accept(event);
            } catch (RuntimeException ignored) {
            }
        }
    }
}
