import { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import {
  Stack,
  useLocalSearchParams,
  useRouter,
  useFocusEffect,
} from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { SafeAreaView } from "react-native-safe-area-context";

import AppModal from "../../components/AppModal";
import GroupLeaderboard from "../../components/GroupLeaderboard";
import RemovedGroupView, {
  type RemovedGroupReason,
} from "../../components/RemovedGroupView";
import { useAppDialog } from "../../contexts/AppDialogContext";
import { supabase } from "../../lib/supabase";
import { usePostHog } from "posthog-react-native";
import { Sentry } from "../../lib/sentry";
import { getCurrentUser } from "../../lib/auth";

type GroupInfo = {
  id: string;
  name: string;
  created_by: string;
  created_at: string;
};

type Member = {
  user_id: string;
  role: "owner" | "member";
  joined_at: string;
};

type Profile = {
  id: string;
  username: string;
  display_name: string | null;
};

type SearchUser = {
  user_id: string;
  username: string;
  display_name: string | null;
};

type DailyProgress = {
  user_id: string;
  username: string;
  display_name: string | null;
  calories_consumed: number | string;
  daily_calorie_goal: number | string | null;
};

type GroupRemoval = {
  group_id: string;
  group_name: string;
  reason: RemovedGroupReason;
  removed_at: string;
};

function errorMessage(error: unknown, fallback = "Please try again.") {
  if (error instanceof Error && error.message) return error.message;

  if (
    typeof error === "object" &&
    error !== null &&
    "message" in error &&
    typeof (error as { message: unknown }).message === "string"
  ) {
    return (error as { message: string }).message;
  }

  return fallback;
}

export default function GroupDetailsScreen() {
  const { id } = useLocalSearchParams<{ id: string | string[] }>();
  const router = useRouter();
  const posthog = usePostHog();
  const { showDialog } = useAppDialog();

  const groupId = Array.isArray(id) ? id[0] : id;

  const [group, setGroup] = useState<GroupInfo | null>(null);
  const [members, setMembers] = useState<Member[]>([]);
  const [profiles, setProfiles] = useState<Record<string, Profile>>({});
  const [dailyProgress, setDailyProgress] = useState<DailyProgress[]>([]);
  const [activeTab, setActiveTab] = useState<"leaderboard" | "members">(
    "leaderboard",
  );
  const [leaderboardRefreshKey, setLeaderboardRefreshKey] = useState(0);

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [progressError, setProgressError] = useState("");

  const [inviteVisible, setInviteVisible] = useState(false);
  const [selectedUser, setSelectedUser] = useState<SearchUser | null>(null);
  const [username, setUsername] = useState("");
  const [searchResults, setSearchResults] = useState<SearchUser[]>([]);
  const [searching, setSearching] = useState(false);
  const [sending, setSending] = useState(false);
  const [searchError, setSearchError] = useState("");

  // Group management (owner tools, leaving, and the "removed" skeleton).
  const [currentUserId, setCurrentUserId] = useState<string | null>(null);
  const [removal, setRemoval] = useState<GroupRemoval | null>(null);
  const [managing, setManaging] = useState(false);

  const loadGroup = useCallback(async () => {
    if (!groupId) {
      setLoading(false);
      setRefreshing(false);
      return;
    }

    // Ask the leaderboard tab to reload along with the rest of the screen.
    setLeaderboardRefreshKey((key) => key + 1);

    const sessionUser = await getCurrentUser();
    setCurrentUserId(sessionUser?.id ?? null);

    // Was this user removed from (or did they leave) this group, or was it
    // deleted? Then show the empty "removed" skeleton instead of the group.
    // If this check fails for any reason, fall through to the normal flow.
    try {
      const { data: removalData, error: removalError } = await supabase
        .from("group_removals")
        .select("group_id, group_name, reason, removed_at")
        .eq("group_id", groupId)
        .maybeSingle();

      if (!removalError && removalData) {
        setRemoval(removalData as GroupRemoval);
        setGroup(null);
        setMembers([]);
        setDailyProgress([]);
        setProgressError("");
        setLoading(false);
        setRefreshing(false);
        return;
      }
    } catch {
      // Ignore and continue with the normal group loading below.
    }

    setRemoval(null);

    try {
      const { data: groupData, error: groupError } = await supabase
        .from("groups")
        .select("id, name, created_by, created_at")
        .eq("id", groupId)
        .single();

      if (groupError) throw groupError;

      setGroup(groupData);

      const { data: memberData, error: memberError } = await supabase
        .from("group_members")
        .select("user_id, role, joined_at")
        .eq("group_id", groupId)
        .order("joined_at", { ascending: true });

      if (memberError) throw memberError;

      const memberList = (memberData ?? []) as Member[];
      setMembers(memberList);

      // Use the device's local calendar date, not UTC.
      const now = new Date();
      const localDate = [
        now.getFullYear(),
        String(now.getMonth() + 1).padStart(2, "0"),
        String(now.getDate()).padStart(2, "0"),
      ].join("-");

      try {
        const { data: progressData, error: progressFetchError } =
          await supabase.rpc("get_group_daily_progress", {
            p_group_id: groupId,
            p_log_date: localDate,
          });

        if (progressFetchError) throw progressFetchError;

        setDailyProgress((progressData ?? []) as DailyProgress[]);
        setProgressError("");
      } catch (error) {
        Sentry.logger.error("Group calorie progress failed to load", {
          operation: "load_group_daily_progress",
        });
        Sentry.captureException(error);
        posthog.capture("group_daily_progress_load_failed");

        setDailyProgress([]);
        setProgressError(
          "Could not load calorie progress. Pull down to retry.",
        );
      }

      const userIds = [...new Set(memberList.map((member) => member.user_id))];

      if (userIds.length > 0) {
        const { data: profileData, error: profileError } = await supabase
          .from("profiles")
          .select("id, username, display_name")
          .in("id", userIds);

        if (profileError) throw profileError;

        const profileMap: Record<string, Profile> = {};
        (profileData ?? []).forEach((profile) => {
          profileMap[profile.id] = profile as Profile;
        });

        setProfiles(profileMap);
      } else {
        setProfiles({});
      }
    } catch (error) {
      Sentry.logger.error("Group details failed to load", {
        operation: "load_group_details",
      });
      Sentry.captureException(error);
      posthog.capture("group_details_load_failed");

      showDialog(
        "Unable to load group",
        error instanceof Error ? error.message : "Please try again.",
        [{ text: "OK" }],
        { type: "error" },
      );
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [groupId, posthog, showDialog]);

  useFocusEffect(
    useCallback(() => {
      posthog.capture("group_viewed");
      setLoading(true);
      void loadGroup();
    }, [loadGroup, posthog]),
  );

  const refresh = () => {
    setRefreshing(true);
    void loadGroup();
  };

  // Search while typing, with a short delay to avoid querying on every keystroke.
  useEffect(() => {
    const searchTerm = username.trim();
    const normalizedSearchTerm = searchTerm.replace(/^@/, "").toLowerCase();

    setSearchError("");

    // Preserve the selected friend in the results.
    if (
      selectedUser &&
      selectedUser.username.toLowerCase() === normalizedSearchTerm
    ) {
      setSearchResults([selectedUser]);
      setSearching(false);
      return;
    }

    setSearchResults([]);

    if (searchTerm.length < 2 || !inviteVisible) {
      setSearching(false);
      return;
    }

    let cancelled = false;
    setSearching(true);

    const timeout = setTimeout(async () => {
      try {
        const { data, error } = await supabase.rpc("search_users_for_invites", {
          p_search: searchTerm,
        });

        if (error) throw error;

        if (!cancelled) {
          setSearchResults((data ?? []) as SearchUser[]);
        }
      } catch (error) {
        if (!cancelled) {
          Sentry.logger.error("Username search failed", {
            operation: "search_users_for_invites",
          });
          Sentry.captureException(error);
          posthog.capture("group_invitee_search_failed");

          setSearchError(
            "Search is temporarily unavailable. You can still enter a username directly.",
          );
        }
      } finally {
        if (!cancelled) {
          setSearching(false);
        }
      }
    }, 350);

    return () => {
      cancelled = true;
      clearTimeout(timeout);
    };
  }, [username, inviteVisible, selectedUser, posthog]);

  const closeInviteModal = () => {
    if (sending) return;

    setInviteVisible(false);
    setUsername("");
    setSelectedUser(null);
    setSearchResults([]);
    setSearchError("");
  };

  const sendInvitation = async () => {
    const targetUsername = (selectedUser?.username ?? username.trim()).replace(
      /^@/,
      "",
    );

    if (!targetUsername) {
      showDialog(
        "Username required",
        "Enter the username of the person you want to invite.",
        [{ text: "OK" }],
        { type: "warning" },
      );
      return;
    }

    if (!groupId) {
      showDialog(
        "Group unavailable",
        "Reopen the group and try again.",
        [{ text: "OK" }],
        { type: "error" },
      );
      return;
    }

    setSending(true);

    try {
      const { error } = await supabase.rpc("send_group_invitation", {
        p_group_id: groupId,
        p_username: targetUsername,
      });

      if (error) throw error;

      Sentry.logger.info("Group invitation sent", {
        operation: "send_group_invitation",
      });
      posthog.capture("group_invitation_sent");

      setInviteVisible(false);
      setUsername("");
      setSelectedUser(null);
      setSearchResults([]);
      setSearchError("");

      showDialog(
        "Invitation sent!",
        `Your invitation to @${targetUsername} has been sent.`,
        [{ text: "Done" }],
        { type: "success" },
      );
    } catch (error) {
      Sentry.logger.error("Group invitation failed", {
        operation: "send_group_invitation",
      });
      Sentry.captureException(error);
      posthog.capture("group_invitation_failed", {
        failure_stage: "send_invitation",
      });

      const message =
        error instanceof Error ? error.message : "Please try again.";

      showDialog(
        "Could not send invitation",
        message,
        [{ text: "OK" }],
        { type: "error" },
      );
    } finally {
      setSending(false);
    }
  };

  const openMemberHistory = (memberId: string) => {
    if (!groupId || !memberId) return;

    router.push({
      pathname: "/group/[id]/history/[memberId]",
      params: {
        id: groupId,
        memberId,
      },
    });
  };

  /* ------------------------------------------------------------------ */
  /* Group management                                                    */
  /* ------------------------------------------------------------------ */

  const isOwner =
    !!group && !!currentUserId && group.created_by === currentUserId;

  const removeMember = async (memberId: string, memberName: string) => {
    if (!groupId || managing) return;

    setManaging(true);

    try {
      const { error } = await supabase.rpc("remove_group_member", {
        p_group_id: groupId,
        p_user_id: memberId,
      });

      if (error) throw error;

      Sentry.logger.info("Group member removed", {
        operation: "remove_group_member",
      });
      posthog.capture("group_member_removed");

      await loadGroup();

      showDialog(
        "Member removed",
        `${memberName} has been removed from the group.`,
        [{ text: "Done" }],
        { type: "success" },
      );
    } catch (error) {
      Sentry.logger.error("Removing group member failed", {
        operation: "remove_group_member",
      });
      Sentry.captureException(error);
      posthog.capture("group_member_remove_failed");

      showDialog(
        "Could not remove member",
        errorMessage(error),
        [{ text: "OK" }],
        { type: "error" },
      );
    } finally {
      setManaging(false);
    }
  };

  const confirmRemoveMember = (memberId: string, memberName: string) => {
    if (managing) return;

    showDialog(
      `Remove ${memberName}?`,
      "They will lose access to this group's leaderboard and activity. You can invite them again later.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Remove",
          style: "destructive",
          onPress: () => void removeMember(memberId, memberName),
        },
      ],
      { type: "confirmation" },
    );
  };

  const deleteGroup = async () => {
    if (!groupId || managing) return;

    const name = group?.name ?? "The group";

    setManaging(true);

    try {
      const { error } = await supabase.rpc("delete_group", {
        p_group_id: groupId,
      });

      if (error) throw error;

      Sentry.logger.info("Group deleted", {
        operation: "delete_group",
      });
      posthog.capture("group_deleted");

      showDialog(
        "Group deleted",
        `${name} has been deleted.`,
        [{ text: "Done", onPress: () => router.back() }],
        { type: "success", cancelable: false },
      );
    } catch (error) {
      Sentry.logger.error("Deleting group failed", {
        operation: "delete_group",
      });
      Sentry.captureException(error);
      posthog.capture("group_delete_failed");

      showDialog(
        "Could not delete group",
        errorMessage(error),
        [{ text: "OK" }],
        { type: "error" },
      );
    } finally {
      setManaging(false);
    }
  };

  const confirmDeleteGroup = () => {
    if (managing) return;

    showDialog(
      "Delete this group?",
      "This permanently deletes the group for everyone. Members will see that it was deleted. This can't be undone.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Delete group",
          style: "destructive",
          onPress: () => void deleteGroup(),
        },
      ],
      { type: "warning" },
    );
  };

  const leaveGroup = async () => {
    if (!groupId || managing) return;

    setManaging(true);

    try {
      const { error } = await supabase.rpc("leave_group", {
        p_group_id: groupId,
      });

      if (error) throw error;

      Sentry.logger.info("Group left", {
        operation: "leave_group",
      });
      posthog.capture("group_left");

      showDialog(
        "You left the group",
        "It will stay in your list until you delete it.",
        [{ text: "Done", onPress: () => router.back() }],
        { type: "success", cancelable: false },
      );
    } catch (error) {
      Sentry.logger.error("Leaving group failed", {
        operation: "leave_group",
      });
      Sentry.captureException(error);
      posthog.capture("group_leave_failed");

      showDialog(
        "Could not leave group",
        errorMessage(error),
        [{ text: "OK" }],
        { type: "error" },
      );
    } finally {
      setManaging(false);
    }
  };

  const confirmLeaveGroup = () => {
    if (managing) return;

    showDialog(
      "Leave this group?",
      "You'll stop appearing on its leaderboard. You can ask the owner to invite you back.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Leave group",
          style: "destructive",
          onPress: () => void leaveGroup(),
        },
      ],
      { type: "confirmation" },
    );
  };

  // Removes the empty "removed" skeleton from this user's list.
  const dismissRemovedGroup = async () => {
    if (!groupId || managing) return;

    setManaging(true);

    try {
      const { error } = await supabase.rpc("dismiss_removed_group", {
        p_group_id: groupId,
      });

      if (error) throw error;

      posthog.capture("removed_group_dismissed");
      router.back();
    } catch (error) {
      Sentry.logger.error("Dismissing removed group failed", {
        operation: "dismiss_removed_group",
      });
      Sentry.captureException(error);
      posthog.capture("removed_group_dismiss_failed");

      showDialog(
        "Could not delete group",
        errorMessage(error),
        [{ text: "OK" }],
        { type: "error" },
      );
    } finally {
      setManaging(false);
    }
  };

  const confirmDeleteRemovedGroup = () => {
    if (managing) return;

    showDialog(
      "Delete this group?",
      "It will be removed from your list.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Delete",
          style: "destructive",
          onPress: () => void dismissRemovedGroup(),
        },
      ],
      { type: "confirmation" },
    );
  };

  return (
    <SafeAreaView style={styles.container} edges={["bottom"]}>
      <Stack.Screen
        options={{
          title: group?.name ?? removal?.group_name ?? "Group details",
          headerStyle: { backgroundColor: "#101010" },
          headerTintColor: "#FFFFFF",
          headerTitleStyle: { fontWeight: "700" },
          headerShadowVisible: false,
          contentStyle: { backgroundColor: "#101010" },
        }}
      />

      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator size="large" color="#B6F36B" />
          <Text style={styles.muted}>Loading group...</Text>
        </View>
      ) : removal ? (
        <RemovedGroupView
          groupName={removal.group_name}
          reason={removal.reason}
          removedAt={removal.removed_at}
          deleting={managing}
          onDelete={confirmDeleteRemovedGroup}
          onBack={() => router.back()}
        />
      ) : !group ? (
        <View style={styles.center}>
          <View style={styles.emptyIcon}>
            <Ionicons name="people-outline" size={30} color="#B6F36B" />
          </View>

          <Text style={styles.heading}>Group not found</Text>
          <Text style={styles.muted}>
            You may not have access to this group.
          </Text>

          <Pressable style={styles.primaryButton} onPress={() => router.back()}>
            <Text style={styles.primaryButtonText}>Go back</Text>
          </Pressable>
        </View>
      ) : (
        <ScrollView
          contentContainerStyle={styles.content}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={refresh}
              tintColor="#B6F36B"
              colors={["#B6F36B"]}
              progressBackgroundColor="#1A1A1A"
            />
          }
        >
          {/* Group overview */}
          <View style={styles.hero}>
            <View style={styles.groupIcon}>
              <Ionicons name="people" size={32} color="#B6F36B" />
            </View>

            <Text style={styles.groupName}>{group.name}</Text>

            <View style={styles.memberCountBadge}>
              <Ionicons name="people-outline" size={14} color="#B6F36B" />
              <Text style={styles.memberCountText}>
                {members.length} {members.length === 1 ? "member" : "members"}
              </Text>
            </View>

            <Text style={styles.heroDescription}>
              Track your progress together.
            </Text>
          </View>

          {/* Tabs */}
          <View style={styles.tabBar}>
            <Pressable
              style={[
                styles.tabButton,
                activeTab === "leaderboard" && styles.tabButtonActive,
              ]}
              onPress={() => setActiveTab("leaderboard")}
              accessibilityRole="tab"
              accessibilityState={{ selected: activeTab === "leaderboard" }}
            >
              <Ionicons
                name="trophy-outline"
                size={16}
                color={activeTab === "leaderboard" ? "#101010" : "#999999"}
              />
              <Text
                style={[
                  styles.tabText,
                  activeTab === "leaderboard" && styles.tabTextActive,
                ]}
              >
                Leaderboard
              </Text>
            </Pressable>

            <Pressable
              style={[
                styles.tabButton,
                activeTab === "members" && styles.tabButtonActive,
              ]}
              onPress={() => setActiveTab("members")}
              accessibilityRole="tab"
              accessibilityState={{ selected: activeTab === "members" }}
            >
              <Ionicons
                name="people-outline"
                size={16}
                color={activeTab === "members" ? "#101010" : "#999999"}
              />
              <Text
                style={[
                  styles.tabText,
                  activeTab === "members" && styles.tabTextActive,
                ]}
              >
                Members
              </Text>
            </Pressable>
          </View>

          {activeTab === "leaderboard" && groupId ? (
            <GroupLeaderboard
              groupId={groupId}
              refreshKey={leaderboardRefreshKey}
            />
          ) : (
            <>
          {/* Members heading */}
          <View style={styles.sectionHeader}>
            <View>
              <Text style={styles.sectionTitle}>Group members</Text>
              <Text style={styles.sectionSubtitle}>
                Today's calorie progress
              </Text>
            </View>

            <View style={styles.countBadge}>
              <Text style={styles.countText}>{members.length}</Text>
            </View>
          </View>

          {!!progressError && (
            <View style={styles.errorBanner}>
              <Ionicons name="alert-circle-outline" size={18} color="#FF8A8A" />
              <Text style={styles.errorBannerText}>{progressError}</Text>
            </View>
          )}

          {/* Member cards */}
          {members.length === 0 ? (
            <View style={styles.emptyCard}>
              <Ionicons name="person-add-outline" size={30} color="#777777" />
              <Text style={styles.emptyTitle}>No members yet</Text>
              <Text style={styles.emptyDescription}>
                Invite friends to start tracking progress together.
              </Text>
            </View>
          ) : (
            members.map((member) => {
              const profile = profiles[member.user_id];
              const progress = dailyProgress.find(
                (item) => item.user_id === member.user_id,
              );

              const memberUsername =
                progress?.username || profile?.username || "";

              const displayName =
                progress?.display_name?.trim() ||
                profile?.display_name?.trim() ||
                memberUsername ||
                "Member";

              const consumed = Number(progress?.calories_consumed) || 0;
              const goal =
                progress?.daily_calorie_goal == null
                  ? null
                  : Number(progress.daily_calorie_goal);

              const percentage =
                goal !== null && goal > 0
                  ? Math.round((consumed / goal) * 100)
                  : null;

              const progressWidth = `${Math.min(
                Math.max(percentage ?? 0, 0),
                100,
              )}%` as `${number}%`;

              const canRemove = isOwner && member.user_id !== currentUserId;

              return (
                <Pressable
                  key={member.user_id}
                  style={({ pressed }) => [
                    styles.memberCard,
                    pressed && styles.memberCardPressed,
                  ]}
                  accessibilityRole="button"
                  accessibilityLabel={`View weekly history for ${displayName}`}
                  onPress={() => openMemberHistory(member.user_id)}
                >
                  <View style={styles.memberTopRow}>
                    <View style={styles.avatar}>
                      <Text style={styles.avatarText}>
                        {displayName.charAt(0).toUpperCase()}
                      </Text>
                    </View>

                    <View style={styles.memberInfo}>
                      <Text style={styles.memberName}>{displayName}</Text>
                      <Text style={styles.usernameLabel}>
                        {memberUsername
                          ? `@${memberUsername}`
                          : "Username unavailable"}
                      </Text>
                    </View>

                    <View
                      style={[
                        styles.roleBadge,
                        member.role === "owner" && styles.ownerBadge,
                      ]}
                    >
                      <Ionicons
                        name={
                          member.role === "owner"
                            ? "shield-checkmark"
                            : "person-outline"
                        }
                        size={11}
                        color={member.role === "owner" ? "#B6F36B" : "#999999"}
                      />
                      <Text
                        style={[
                          styles.roleText,
                          member.role === "owner" && styles.ownerText,
                        ]}
                      >
                        {member.role === "owner" ? "Owner" : "Member"}
                      </Text>
                    </View>
                  </View>

                  <View style={styles.memberProgress}>
                    <View style={styles.calorieNumbers}>
                      <View>
                        <Text style={styles.caloriesConsumed}>
                          {Math.round(consumed).toLocaleString()}
                          <Text style={styles.kcalLabel}> kcal</Text>
                        </Text>
                        <Text style={styles.calorieGoal}>
                          {goal !== null && goal > 0
                            ? `of ${Math.round(goal).toLocaleString()} kcal goal`
                            : "Daily goal not set"}
                        </Text>
                      </View>

                      {percentage !== null && (
                        <View style={styles.percentageBadge}>
                          <Text style={styles.progressPercentage}>
                            {percentage}%
                          </Text>
                        </View>
                      )}
                    </View>

                    {goal !== null && goal > 0 && (
                      <View style={styles.progressTrack}>
                        <View
                          style={[
                            styles.progressFill,
                            { width: progressWidth },
                          ]}
                        />
                      </View>
                    )}

                    {percentage !== null && percentage >= 100 && (
                      <View style={styles.goalReachedRow}>
                        <Ionicons
                          name="checkmark-circle"
                          size={14}
                          color="#B6F36B"
                        />
                        <Text style={styles.goalReached}>
                          Daily goal reached
                        </Text>
                      </View>
                    )}
                  </View>

                  <View
                    style={[
                      styles.historyHintRow,
                      canRemove && styles.historyHintRowSplit,
                    ]}
                  >
                    {canRemove && (
                      <Pressable
                        style={({ pressed }) => [
                          styles.removeMemberButton,
                          pressed && styles.memberCardPressed,
                          managing && styles.disabledButton,
                        ]}
                        onPress={() =>
                          confirmRemoveMember(member.user_id, displayName)
                        }
                        disabled={managing}
                        hitSlop={6}
                        accessibilityRole="button"
                        accessibilityLabel={`Remove ${displayName} from the group`}
                      >
                        <Ionicons
                          name="person-remove-outline"
                          size={14}
                          color="#FF7777"
                        />
                        <Text style={styles.removeMemberText}>Remove</Text>
                      </Pressable>
                    )}

                    <View style={styles.historyHintLink}>
                      <Text style={styles.historyHint}>
                        View weekly history
                      </Text>
                      <Ionicons
                        name="chevron-forward"
                        size={16}
                        color="#B6F36B"
                      />
                    </View>
                  </View>
                </Pressable>
              );
            })
          )}
            </>
          )}

          {/* Invite friends */}
          <Pressable
            style={({ pressed }) => [
              styles.inviteButton,
              pressed && styles.inviteButtonPressed,
            ]}
            onPress={() => setInviteVisible(true)}
          >
            <Ionicons name="person-add-outline" size={19} color="#101010" />
            <Text style={styles.inviteButtonText}>Invite friends</Text>
          </Pressable>

          {/* Owner: delete the group. Members: leave the group. */}
          {isOwner ? (
            <Pressable
              style={({ pressed }) => [
                styles.dangerButton,
                pressed && styles.inviteButtonPressed,
                managing && styles.disabledButton,
              ]}
              onPress={confirmDeleteGroup}
              disabled={managing}
              accessibilityRole="button"
              accessibilityLabel="Delete this group"
            >
              {managing ? (
                <ActivityIndicator color="#FF7777" />
              ) : (
                <>
                  <Ionicons name="trash-outline" size={18} color="#FF7777" />
                  <Text style={styles.dangerButtonText}>Delete group</Text>
                </>
              )}
            </Pressable>
          ) : (
            <Pressable
              style={({ pressed }) => [
                styles.dangerButton,
                pressed && styles.inviteButtonPressed,
                managing && styles.disabledButton,
              ]}
              onPress={confirmLeaveGroup}
              disabled={managing}
              accessibilityRole="button"
              accessibilityLabel="Leave this group"
            >
              {managing ? (
                <ActivityIndicator color="#FF7777" />
              ) : (
                <>
                  <Ionicons name="exit-outline" size={18} color="#FF7777" />
                  <Text style={styles.dangerButtonText}>Leave group</Text>
                </>
              )}
            </Pressable>
          )}

          <View style={styles.privacyNote}>
            <Ionicons name="lock-closed-outline" size={15} color="#777777" />
            <Text style={styles.footer}>
              Only daily calorie progress, points and streaks are shared.
              Individual food logs remain private.
            </Text>
          </View>
        </ScrollView>
      )}

      {/* Invite friends modal */}
      <AppModal
        visible={inviteVisible}
        onClose={closeInviteModal}
        title="Invite a friend"
        subtitle="Find people by username or display name and invite them to your group."
        presentation="bottom"
        closeOnBackdropPress={!sending}
        loading={sending}
        footer={
          <View style={styles.inviteModalFooter}>
            <Pressable
              style={[styles.sendButton, sending && styles.disabledButton]}
              onPress={() => void sendInvitation()}
              disabled={sending}
            >
              {sending ? (
                <ActivityIndicator color="#101010" />
              ) : (
                <>
                  <Ionicons name="send-outline" size={17} color="#101010" />
                  <Text style={styles.sendButtonText}>Send invitation</Text>
                </>
              )}
            </Pressable>

            <Pressable
              style={styles.cancelButton}
              onPress={closeInviteModal}
              disabled={sending}
            >
              <Text style={styles.cancelButtonText}>Cancel</Text>
            </Pressable>
          </View>
        }
      >
        <View style={styles.modalIcon}>
          <Ionicons name="person-add" size={23} color="#B6F36B" />
        </View>

        <Text style={styles.inputLabel}>USERNAME</Text>

        <View style={styles.inputContainer}>
          <Ionicons name="search-outline" size={19} color="#777777" />

          <TextInput
            style={styles.input}
            placeholder="Search username..."
            placeholderTextColor="#777777"
            value={username}
            onChangeText={(text) => {
              setUsername(text);
              setSelectedUser(null);
            }}
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="send"
            onSubmitEditing={() => void sendInvitation()}
            editable={!sending}
            autoFocus
          />

          {searching && (
            <ActivityIndicator size="small" color="#B6F36B" />
          )}
        </View>

        {!!searchError && (
          <Text style={styles.errorText}>{searchError}</Text>
        )}

        {username.trim().length >= 2 &&
          !searching &&
          !searchError &&
          searchResults.length === 0 && (
            <Text style={styles.searchStatusText}>
              No matches. You can still invite by exact username.
            </Text>
          )}

        {searchResults.length > 0 && (
          <View style={styles.resultsContainer}>
            <Text style={styles.resultsTitle}>MATCHING USERS</Text>

            {searchResults.map((user) => {
              const displayName =
                user.display_name?.trim() || user.username;
              const isSelected = selectedUser?.user_id === user.user_id;

              return (
                <Pressable
                  key={user.user_id}
                  style={({ pressed }) => [
                    styles.resultRow,
                    isSelected && styles.resultRowSelected,
                    pressed && styles.resultRowPressed,
                  ]}
                  onPress={() => {
                    setSelectedUser(user);
                    setUsername(user.username);
                  }}
                  disabled={sending}
                  accessibilityRole="button"
                  accessibilityState={{ selected: isSelected }}
                >
                  <View
                    style={[
                      styles.resultAvatar,
                      isSelected && styles.resultAvatarSelected,
                    ]}
                  >
                    <Text style={styles.resultAvatarText}>
                      {displayName.charAt(0).toUpperCase()}
                    </Text>
                  </View>

                  <View style={styles.resultInfo}>
                    <Text style={styles.resultName}>{displayName}</Text>
                    <Text style={styles.usernameLabel}>
                      @{user.username}
                    </Text>
                  </View>

                  <View style={styles.selectionIndicator}>
                    <Ionicons
                      name={
                        isSelected
                          ? "checkmark-circle"
                          : "ellipse-outline"
                      }
                      size={20}
                      color={isSelected ? "#B6F36B" : "#666666"}
                    />
                    <Text
                      style={[
                        styles.selectLabel,
                        isSelected && styles.selectedLabel,
                      ]}
                    >
                      {isSelected ? "Selected" : "Select"}
                    </Text>
                  </View>
                </Pressable>
              );
            })}
          </View>
        )}
      </AppModal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#101010",
  },
  content: {
    padding: 20,
    paddingBottom: 36,
  },
  center: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
    backgroundColor: "#101010",
  },
  emptyIcon: {
    width: 68,
    height: 68,
    borderRadius: 22,
    backgroundColor: "#1A1A1A",
    borderWidth: 1,
    borderColor: "#303030",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 18,
  },
  hero: {
    alignItems: "center",
    backgroundColor: "#1A1A1A",
    padding: 25,
    borderRadius: 22,
    marginBottom: 30,
    borderWidth: 1,
    borderColor: "#303030",
  },
  groupIcon: {
    width: 72,
    height: 72,
    borderRadius: 24,
    backgroundColor: "#252D20",
    borderWidth: 1,
    borderColor: "#46543A",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 16,
  },
  groupName: {
    fontSize: 24,
    fontWeight: "800",
    color: "#FFFFFF",
    textAlign: "center",
  },
  memberCountBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: "#252D20",
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 20,
    marginTop: 12,
  },
  memberCountText: {
    color: "#B6F36B",
    fontSize: 12,
    fontWeight: "700",
  },
  heroDescription: {
    color: "#888888",
    fontSize: 13,
    marginTop: 13,
  },
  heading: {
    fontSize: 22,
    fontWeight: "700",
    color: "#FFFFFF",
  },
  muted: {
    color: "#888888",
    fontSize: 14,
    marginTop: 8,
    textAlign: "center",
  },
  sectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 16,
  },
  sectionTitle: {
    fontSize: 19,
    fontWeight: "800",
    color: "#FFFFFF",
  },
  sectionSubtitle: {
    fontSize: 12,
    color: "#888888",
    marginTop: 4,
  },
  countBadge: {
    minWidth: 32,
    height: 32,
    paddingHorizontal: 9,
    borderRadius: 11,
    backgroundColor: "#252D20",
    alignItems: "center",
    justifyContent: "center",
  },
  countText: {
    color: "#B6F36B",
    fontSize: 13,
    fontWeight: "800",
  },
  tabBar: {
    flexDirection: "row",
    backgroundColor: "#1A1A1A",
    borderWidth: 1,
    borderColor: "#303030",
    borderRadius: 16,
    padding: 4,
    marginBottom: 22,
  },
  tabButton: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 7,
    paddingVertical: 12,
    borderRadius: 12,
  },
  tabButtonActive: {
    backgroundColor: "#B6F36B",
  },
  tabText: {
    color: "#999999",
    fontSize: 14,
    fontWeight: "700",
  },
  tabTextActive: {
    color: "#101010",
  },
  errorBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
    backgroundColor: "#2A1B1B",
    borderWidth: 1,
    borderColor: "#553030",
    padding: 13,
    borderRadius: 12,
    marginBottom: 14,
  },
  errorBannerText: {
    color: "#FFAAAA",
    fontSize: 12,
    flex: 1,
    lineHeight: 18,
  },
  memberCard: {
    backgroundColor: "#1A1A1A",
    borderRadius: 18,
    padding: 16,
    marginBottom: 13,
    borderWidth: 1,
    borderColor: "#303030",
  },
  memberCardPressed: {
    opacity: 0.75,
    borderColor: "#718C4D",
  },
  memberTopRow: {
    flexDirection: "row",
    alignItems: "center",
  },
  avatar: {
    width: 46,
    height: 46,
    borderRadius: 16,
    backgroundColor: "#252D20",
    borderWidth: 1,
    borderColor: "#46543A",
    alignItems: "center",
    justifyContent: "center",
    marginRight: 12,
  },
  avatarText: {
    fontSize: 18,
    fontWeight: "800",
    color: "#B6F36B",
  },
  memberInfo: {
    flex: 1,
  },
  memberName: {
    fontSize: 15,
    fontWeight: "700",
    color: "#FFFFFF",
  },
  usernameLabel: {
    fontSize: 12,
    color: "#888888",
    marginTop: 4,
  },
  roleBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    backgroundColor: "#252525",
    paddingHorizontal: 9,
    paddingVertical: 6,
    borderRadius: 9,
  },
  ownerBadge: {
    backgroundColor: "#252D20",
    borderWidth: 1,
    borderColor: "#46543A",
  },
  roleText: {
    fontSize: 11,
    fontWeight: "700",
    color: "#999999",
  },
  ownerText: {
    color: "#B6F36B",
  },
  memberProgress: {
    marginTop: 19,
  },
  calorieNumbers: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 12,
  },
  caloriesConsumed: {
    color: "#FFFFFF",
    fontSize: 25,
    fontWeight: "800",
    letterSpacing: -0.6,
  },
  kcalLabel: {
    color: "#888888",
    fontSize: 12,
    fontWeight: "500",
  },
  calorieGoal: {
    color: "#888888",
    fontSize: 12,
    marginTop: 4,
  },
  percentageBadge: {
    backgroundColor: "#252D20",
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  progressPercentage: {
    color: "#B6F36B",
    fontSize: 13,
    fontWeight: "800",
  },
  progressTrack: {
    height: 8,
    backgroundColor: "#303030",
    borderRadius: 8,
    overflow: "hidden",
  },
  progressFill: {
    height: "100%",
    backgroundColor: "#B6F36B",
    borderRadius: 8,
  },
  goalReachedRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginTop: 10,
  },
  goalReached: {
    color: "#B6F36B",
    fontSize: 12,
    fontWeight: "700",
  },
  emptyCard: {
    padding: 26,
    borderRadius: 18,
    backgroundColor: "#1A1A1A",
    borderWidth: 1,
    borderColor: "#303030",
    alignItems: "center",
  },
  emptyTitle: {
    color: "#FFFFFF",
    fontSize: 16,
    fontWeight: "700",
    marginTop: 14,
  },
  emptyDescription: {
    color: "#888888",
    fontSize: 13,
    textAlign: "center",
    lineHeight: 19,
    marginTop: 7,
  },
  historyHintRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 5,
    marginTop: 16,
    paddingTop: 12,
    borderTopWidth: 1,
    borderTopColor: "#303030",
  },
  historyHint: {
    color: "#B6F36B",
    fontSize: 12,
    fontWeight: "700",
  },
  historyHintRowSplit: {
    justifyContent: "space-between",
  },
  historyHintLink: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  removeMemberButton: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: "#2A1D1D",
    borderWidth: 1,
    borderColor: "#573232",
    borderRadius: 9,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  removeMemberText: {
    color: "#FF7777",
    fontSize: 12,
    fontWeight: "700",
  },
  dangerButton: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 9,
    minHeight: 50,
    backgroundColor: "#2A1D1D",
    borderWidth: 1,
    borderColor: "#573232",
    padding: 15,
    borderRadius: 14,
    marginTop: 12,
  },
  dangerButtonText: {
    color: "#FF7777",
    fontSize: 14,
    fontWeight: "800",
  },
  inviteButton: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 9,
    backgroundColor: "#B6F36B",
    padding: 16,
    borderRadius: 14,
    marginTop: 13,
  },
  inviteButtonPressed: {
    opacity: 0.8,
  },
  inviteButtonText: {
    color: "#101010",
    fontSize: 15,
    fontWeight: "800",
  },
  privacyNote: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "center",
    gap: 8,
    marginTop: 20,
    paddingHorizontal: 10,
  },
  footer: {
    flex: 1,
    textAlign: "center",
    fontSize: 11,
    lineHeight: 17,
    color: "#777777",
  },
  primaryButton: {
    backgroundColor: "#B6F36B",
    paddingHorizontal: 24,
    paddingVertical: 13,
    borderRadius: 12,
    marginTop: 22,
  },
  primaryButtonText: {
    color: "#101010",
    fontWeight: "800",
    fontSize: 14,
  },

  // Invite modal styles
  inviteModalFooter: {
    gap: 8,
  },
  modalIcon: {
    width: 48,
    height: 48,
    borderRadius: 15,
    backgroundColor: "#252D20",
    borderWidth: 1,
    borderColor: "#46543A",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 18,
  },
  inputLabel: {
    color: "#AAAAAA",
    fontSize: 11,
    fontWeight: "800",
    letterSpacing: 1,
    marginBottom: 9,
  },
  inputContainer: {
    height: 53,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 14,
    borderWidth: 1,
    borderColor: "#383838",
    borderRadius: 13,
    backgroundColor: "#101010",
  },
  input: {
    flex: 1,
    height: "100%",
    fontSize: 14,
    color: "#FFFFFF",
  },
  searchStatusText: {
    color: "#999999",
    fontSize: 12,
    marginTop: 12,
    lineHeight: 18,
  },
  errorText: {
    color: "#FF8A8A",
    fontSize: 12,
    marginTop: 10,
    lineHeight: 18,
  },
  resultsContainer: {
    marginTop: 19,
  },
  resultsTitle: {
    color: "#999999",
    fontSize: 10,
    fontWeight: "800",
    letterSpacing: 1,
    marginBottom: 8,
  },
  resultRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 11,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: "#383838",
  },
  resultAvatar: {
    width: 40,
    height: 40,
    borderRadius: 13,
    backgroundColor: "#252D20",
    alignItems: "center",
    justifyContent: "center",
    marginRight: 11,
  },
  resultAvatarText: {
    color: "#B6F36B",
    fontWeight: "800",
    fontSize: 15,
  },
  resultInfo: {
    flex: 1,
  },
  resultName: {
    color: "#FFFFFF",
    fontSize: 14,
    fontWeight: "700",
  },
  selectLabel: {
    color: "#B6F36B",
    fontSize: 12,
    fontWeight: "700",
  },
  sendButton: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 9,
    backgroundColor: "#B6F36B",
    padding: 15,
    borderRadius: 13,
  },
  sendButtonText: {
    color: "#101010",
    fontSize: 14,
    fontWeight: "800",
  },
  disabledButton: {
    opacity: 0.6,
  },
  cancelButton: {
    height: 45,
    alignItems: "center",
    justifyContent: "center",
  },
  cancelButtonText: {
    color: "#999999",
    fontSize: 13,
    fontWeight: "700",
  },
  resultRowSelected: {
    backgroundColor: "#252D20",
    borderWidth: 1,
    borderColor: "#46543A",
    borderRadius: 12,
    paddingHorizontal: 10,
    marginBottom: 8,
  },
  resultRowPressed: {
    opacity: 0.75,
  },
  resultAvatarSelected: {
    backgroundColor: "#34452A",
  },
  selectionIndicator: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  selectedLabel: {
    color: "#B6F36B",
  },
});
