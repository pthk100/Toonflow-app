import axios from "axios";
import { registerApiLanguage } from "@/lib/i18n";
import { registerApiResponses } from "@/lib/http";

const client = axios.create({ baseURL: "/api/workspaces/files", headers: { "x-mymypanda-workspace": "1" } });
registerApiLanguage(client);
registerApiResponses(client);

export default client;
