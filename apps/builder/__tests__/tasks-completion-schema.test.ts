import { describe, expect, test } from "vitest"
import {
  completeTaskPublicRequest,
  completeTaskSessionRequest,
  correctTaskResultRequest,
  updateTaskPublicRequest,
  updateTaskSessionRequest,
} from "@/features/tasks/schema/public"

describe("tasks completion and result schemas", () => {
  describe("completeTaskPublicRequest", () => {
    test("accepts valid id with omitted result", () => {
      expect(completeTaskPublicRequest.safeParse({ id: "1" }).success).toBe(
        true,
      )
    })

    test("accepts valid trimmed result", () => {
      const parsed = completeTaskPublicRequest.parse({
        id: "1",
        result: "  Заказ собран и отправлен  ",
      })
      expect(parsed).toMatchObject({
        id: "1",
        result: "Заказ собран и отправлен",
      })
    })

    test("rejects empty or whitespace-only result", () => {
      expect(
        completeTaskPublicRequest.safeParse({ id: "1", result: "" }).success,
      ).toBe(false)
      expect(
        completeTaskPublicRequest.safeParse({ id: "1", result: "   " }).success,
      ).toBe(false)
    })

    test("rejects result exceeding maxCommentLength", () => {
      expect(
        completeTaskPublicRequest.safeParse({
          id: "1",
          result: "x".repeat(10_001),
        }).success,
      ).toBe(false)
    })

    test("rejects non-numeric id", () => {
      expect(completeTaskPublicRequest.safeParse({ id: "abc" }).success).toBe(
        false,
      )
    })
  })

  describe("completeTaskSessionRequest", () => {
    test("requires result and valid workspaceId", () => {
      expect(
        completeTaskSessionRequest.safeParse({ id: "1", workspaceId: "2" })
          .success,
      ).toBe(false)
      expect(
        completeTaskSessionRequest.safeParse({
          id: "1",
          result: "Готово",
        }).success,
      ).toBe(false)
    })

    test("rejects empty or whitespace-only result", () => {
      expect(
        completeTaskSessionRequest.safeParse({
          id: "1",
          workspaceId: "2",
          result: "   ",
        }).success,
      ).toBe(false)
    })

    test("accepts valid workspaceId and trimmed result", () => {
      const parsed = completeTaskSessionRequest.parse({
        id: "1",
        workspaceId: "2",
        result: "  Все вопросы решены  ",
      })
      expect(parsed).toMatchObject({
        id: "1",
        workspaceId: "2",
        result: "Все вопросы решены",
      })
    })

    test("rejects result exceeding maxCommentLength", () => {
      expect(
        completeTaskSessionRequest.safeParse({
          id: "1",
          workspaceId: "2",
          result: "x".repeat(10_001),
        }).success,
      ).toBe(false)
    })
  })

  describe("updateTaskSessionRequest", () => {
    test("rejects status done", () => {
      expect(
        updateTaskSessionRequest.safeParse({
          id: "1",
          workspaceId: "2",
          status: "done",
        }).success,
      ).toBe(false)
    })

    test("accepts open and canceled statuses with workspaceId", () => {
      for (const status of ["todo", "in_progress", "canceled"] as const) {
        expect(
          updateTaskSessionRequest.safeParse({
            id: "1",
            workspaceId: "2",
            status,
          }).success,
        ).toBe(true)
      }
    })

    test("accepts reason and trims it", () => {
      const parsed = updateTaskSessionRequest.parse({
        id: "1",
        workspaceId: "2",
        reason: "  Клиент перенёс встречу  ",
      })
      expect(parsed).toMatchObject({
        id: "1",
        workspaceId: "2",
        reason: "Клиент перенёс встречу",
      })
    })

    test("rejects missing or invalid workspaceId", () => {
      expect(
        updateTaskSessionRequest.safeParse({
          id: "1",
          status: "in_progress",
        }).success,
      ).toBe(false)
    })
  })

  describe("correctTaskResultRequest", () => {
    test("accepts valid id, messageId, and result", () => {
      const parsed = correctTaskResultRequest.parse({
        id: "1",
        messageId: "10",
        result: "  Исправленный результат  ",
      })
      expect(parsed).toMatchObject({
        id: "1",
        messageId: "10",
        result: "Исправленный результат",
      })
    })

    test("requires result and rejects whitespace", () => {
      expect(
        correctTaskResultRequest.safeParse({
          id: "1",
          messageId: "10",
        }).success,
      ).toBe(false)
      expect(
        correctTaskResultRequest.safeParse({
          id: "1",
          messageId: "10",
          result: "   ",
        }).success,
      ).toBe(false)
    })

    test("requires valid id and messageId", () => {
      expect(
        correctTaskResultRequest.safeParse({
          id: "abc",
          messageId: "10",
          result: "Исправление",
        }).success,
      ).toBe(false)
      expect(
        correctTaskResultRequest.safeParse({
          id: "1",
          messageId: "xyz",
          result: "Исправление",
        }).success,
      ).toBe(false)
    })
  })

  describe("updateTaskPublicRequest", () => {
    test("accepts optional reason and trims it", () => {
      expect(updateTaskPublicRequest.safeParse({ id: "1" }).success).toBe(true)
      const parsed = updateTaskPublicRequest.parse({
        id: "1",
        reason: "  Срочный перенос срока  ",
      })
      expect(parsed).toMatchObject({
        id: "1",
        reason: "Срочный перенос срока",
      })
    })

    test("allows status done on public API", () => {
      expect(
        updateTaskPublicRequest.safeParse({
          id: "1",
          status: "done",
        }).success,
      ).toBe(true)
    })
  })
})
