import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";

export type RemovedGroupReason = "removed" | "left" | "group_deleted";

type Props = {
  groupName: string;
  reason: RemovedGroupReason;
  removedAt: string;
  deleting: boolean;
  onDelete: () => void;
  onBack: () => void;
};

const COPY: Record<
  RemovedGroupReason,
  { title: string; description: string; icon: "remove-circle-outline" | "exit-outline" | "trash-outline" }
> = {
  removed: {
    title: "You were removed from this group",
    description:
      "The group owner removed you, so you can no longer see its leaderboard or members. You can delete it from your list whenever you like.",
    icon: "remove-circle-outline",
  },
  left: {
    title: "You left this group",
    description:
      "You're no longer a member. Delete it from your list, or ask the owner to invite you back.",
    icon: "exit-outline",
  },
  group_deleted: {
    title: "This group was deleted",
    description:
      "The owner deleted this group. Delete it from your list to clear it.",
    icon: "trash-outline",
  },
};

/**
 * What a user sees when they are no longer part of a group: an empty
 * "skeleton" of it with one action, deleting it from their list.
 */
export default function RemovedGroupView({
  groupName,
  reason,
  removedAt,
  deleting,
  onDelete,
  onBack,
}: Props) {
  const copy = COPY[reason];

  const date = new Date(removedAt);
  const dateLabel = Number.isNaN(date.getTime())
    ? ""
    : date.toLocaleDateString(undefined, {
        day: "numeric",
        month: "short",
        year: "numeric",
      });

  return (
    <ScrollView
      contentContainerStyle={styles.content}
      showsVerticalScrollIndicator={false}
    >
      {/* Greyed-out group overview */}
      <View style={styles.hero}>
        <View style={styles.groupIcon}>
          <Ionicons name="people-outline" size={32} color="#666666" />
        </View>

        <Text style={styles.groupName} numberOfLines={2}>
          {groupName}
        </Text>

        <View style={styles.statusBadge}>
          <Ionicons name={copy.icon} size={14} color="#FF8A8A" />
          <Text style={styles.statusBadgeText}>
            {reason === "group_deleted"
              ? "Deleted"
              : reason === "left"
                ? "You left"
                : "Removed"}
          </Text>
        </View>

        {!!dateLabel && <Text style={styles.dateText}>{dateLabel}</Text>}
      </View>

      {/* Message */}
      <View style={styles.messageCard}>
        <Text style={styles.messageTitle}>{copy.title}</Text>
        <Text style={styles.messageText}>{copy.description}</Text>
      </View>

      {/* Skeleton placeholders: the group's content is no longer visible */}
      <View style={styles.skeletonList} accessible={false}>
        {[0, 1, 2].map((index) => (
          <View key={index} style={styles.skeletonCard}>
            <View style={styles.skeletonAvatar} />
            <View style={styles.skeletonLines}>
              <View style={[styles.skeletonLine, styles.skeletonLineLong]} />
              <View style={[styles.skeletonLine, styles.skeletonLineShort]} />
            </View>
            <View style={styles.skeletonPill} />
          </View>
        ))}
      </View>

      {/* Actions */}
      <Pressable
        style={({ pressed }) => [
          styles.deleteButton,
          pressed && styles.pressed,
          deleting && styles.disabled,
        ]}
        onPress={onDelete}
        disabled={deleting}
        accessibilityRole="button"
        accessibilityLabel="Delete group from your list"
      >
        {deleting ? (
          <ActivityIndicator color="#FF7777" />
        ) : (
          <>
            <Ionicons name="trash-outline" size={18} color="#FF7777" />
            <Text style={styles.deleteButtonText}>Delete group</Text>
          </>
        )}
      </Pressable>

      <Pressable
        style={styles.backButton}
        onPress={onBack}
        disabled={deleting}
        accessibilityRole="button"
      >
        <Text style={styles.backButtonText}>Back</Text>
      </Pressable>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: {
    padding: 20,
    paddingBottom: 36,
  },
  hero: {
    alignItems: "center",
    backgroundColor: "#1A1A1A",
    padding: 25,
    borderRadius: 22,
    marginBottom: 16,
    borderWidth: 1,
    borderColor: "#303030",
  },
  groupIcon: {
    width: 72,
    height: 72,
    borderRadius: 24,
    backgroundColor: "#202020",
    borderWidth: 1,
    borderColor: "#333333",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 16,
  },
  groupName: {
    fontSize: 22,
    fontWeight: "800",
    color: "#A0A0A0",
    textAlign: "center",
  },
  statusBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: "#2A1D1D",
    borderWidth: 1,
    borderColor: "#573232",
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 20,
    marginTop: 12,
  },
  statusBadgeText: {
    color: "#FF8A8A",
    fontSize: 12,
    fontWeight: "700",
  },
  dateText: {
    color: "#707070",
    fontSize: 12,
    marginTop: 10,
  },
  messageCard: {
    backgroundColor: "#1A1A1A",
    borderRadius: 18,
    borderWidth: 1,
    borderColor: "#303030",
    padding: 18,
    marginBottom: 16,
  },
  messageTitle: {
    color: "#FFFFFF",
    fontSize: 16,
    fontWeight: "800",
  },
  messageText: {
    color: "#999999",
    fontSize: 13,
    lineHeight: 20,
    marginTop: 8,
  },
  skeletonList: {
    gap: 10,
    marginBottom: 20,
    opacity: 0.5,
  },
  skeletonCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    backgroundColor: "#1A1A1A",
    borderRadius: 16,
    borderWidth: 1,
    borderColor: "#262626",
    padding: 14,
  },
  skeletonAvatar: {
    width: 44,
    height: 44,
    borderRadius: 15,
    backgroundColor: "#262626",
  },
  skeletonLines: {
    flex: 1,
    gap: 8,
  },
  skeletonLine: {
    height: 10,
    borderRadius: 5,
    backgroundColor: "#262626",
  },
  skeletonLineLong: {
    width: "70%",
  },
  skeletonLineShort: {
    width: "40%",
  },
  skeletonPill: {
    width: 44,
    height: 22,
    borderRadius: 11,
    backgroundColor: "#262626",
  },
  deleteButton: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 9,
    minHeight: 52,
    backgroundColor: "#2A1D1D",
    borderWidth: 1,
    borderColor: "#573232",
    borderRadius: 14,
    paddingHorizontal: 16,
  },
  deleteButtonText: {
    color: "#FF7777",
    fontSize: 15,
    fontWeight: "800",
  },
  backButton: {
    height: 46,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 6,
  },
  backButtonText: {
    color: "#999999",
    fontSize: 13,
    fontWeight: "700",
  },
  pressed: {
    opacity: 0.8,
  },
  disabled: {
    opacity: 0.6,
  },
});
