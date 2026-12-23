import { Router } from "express";
import { success } from "@mymypanda/multi-tenant-scaffold/host/lib/responseFormat";
import { listPrices } from "../index";

export default Router().get("/", async (req, res) => {
  res.set("Cache-Control", "no-store").json(success(await listPrices(req)));
});
