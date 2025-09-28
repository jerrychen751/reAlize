"""
This script intentionally contains subtle bugs that are easy to miss at a glance
but easier to understand by stepping with breakpoints in a debugger.

- Mutable default argument in `append_item` persists across calls.
- Grid built with list multiplication aliases rows.
"""

def append_item(value, container=[]):
    # Intended: each call returns a new list with just `value`
    # Bug: `container` is evaluated once at function definition time and reused
    container.append(value)
    return container


def build_grid(rows, cols):
    # Intended: independent rows
    # Bug: all rows reference the same inner list due to list multiplication
    grid = [[0] * cols] * rows
    grid[0][0] = 1
    grid[1][0] = 2
    return grid


if __name__ == "__main__":
    a = append_item("first")
    b = append_item("second")
    print("a:", a)  # Unexpected: ['first', 'second']
    print("b:", b)  # Unexpected: same object as 'a'

    g = build_grid(3, 3)
    print("grid:", g)  # Unexpected: first column updated in all rows

