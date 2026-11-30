import { expect, it } from "vitest";
import { parseCleaningPersonName } from "./cleaning-person-name";

it("requires two words and folds accents, spaces and capitalization for duplicate detection", () => {
  expect(parseCleaningPersonName("Ana")).toBeNull();
  expect(parseCleaningPersonName("Ana 12")).toBeNull();
  expect(parseCleaningPersonName("  ÁNA   PÉREZ ")).toEqual({ name: "Ána Pérez", normalizedName: "ana perez" });
  expect(parseCleaningPersonName("mARIA dEL cARMEN")?.name).toBe("Maria Del Carmen");
  expect(parseCleaningPersonName("Ana Perez")?.normalizedName).toBe("ana perez");
});
