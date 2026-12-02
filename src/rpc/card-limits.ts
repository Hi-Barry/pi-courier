/**
 * 单条聊天消息的字符上限（spec #366）。
 *
 * 取值与 transport 单条消息上限同源（4000）；时间线卡滚动与普通消息分片
 * 共用这一处，不再各自写 4000 字面量。
 */
export const CHAT_MESSAGE_SPLIT_LIMIT = 4000;
