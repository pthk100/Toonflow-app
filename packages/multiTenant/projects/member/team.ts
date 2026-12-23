import type { UserModule } from "@mymypanda/multi-tenant-scaffold/member/types";
import { IconUsersGroup } from "@tabler/icons-vue";
import { translate } from "@mymypanda/i18n/vue";
import teamGroups from "./teamGroups.vue";

export default {
  name: "team",
  mounts: [{ point: "home.page", id: "team", label: translate("团队"), icon: IconUsersGroup, component: teamGroups }],
} satisfies UserModule;
