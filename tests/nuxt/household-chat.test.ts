import { mockNuxtImport } from "@nuxt/test-utils/runtime";
import { flushPromises, mount } from "@vue/test-utils";
import { expect, it, vi } from "vite-plus/test";
import { ref } from "vue";
// @ts-expect-error Nuxt transforms Vue SFC imports in this test project.
import HouseholdChat from "../../app/components/household-chat.vue";

const { send } = vi.hoisted(() => ({ send: vi.fn() }));

mockNuxtImport("useConvexQuery", () => () => ({
  data: ref([
    {
      _id: "message-1",
      _creationTime: 1,
      senderId: "user-2",
      senderName: "Sam",
      body: "<b>Groceries done</b>",
      isOwn: false,
    },
  ]),
  error: ref(null),
  isPending: ref(false),
}));

mockNuxtImport("useConvexMutation", () => () => ({
  mutate: send,
  isPending: ref(false),
  error: ref(null),
}));

mockNuxtImport("useConvexUser", () => () => ({ user: ref({ _id: "user-1" }) }));

it("renders incoming messages as text and clears a sent draft", async () => {
  send.mockResolvedValue("message-2");
  const wrapper = mount(HouseholdChat);

  const message = wrapper.get(".chat-message-body");
  expect(message.text()).toBe("<b>Groceries done</b>");
  expect(message.find("b").exists()).toBe(false);

  const draft = wrapper.get<HTMLTextAreaElement>("textarea");
  await draft.setValue("Thanks!");
  await wrapper.get("form").trigger("submit");
  await flushPromises();

  expect(send).toHaveBeenCalledWith({ body: "Thanks!" });
  expect(draft.element.value).toBe("");
  wrapper.unmount();
});
