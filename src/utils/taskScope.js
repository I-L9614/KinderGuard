// Shared task-visibility rules. A task is owned by the person it was assigned
// to (assignedTo), or by its creator when it was never assigned (the legacy
// self-task). A user sees every task they own or created; ownership alone
// drives reminders, AI and alert feeds.
export const taskOwnerId = (task) => task.assignedTo || task.createdBy;

export const ownedTasksFilter = (userId) => ({
  $or: [{ assignedTo: userId }, { assignedTo: null, createdBy: userId }],
});

export const visibleTasksFilter = (userId) => ({
  $or: [{ assignedTo: userId }, { createdBy: userId }],
});
