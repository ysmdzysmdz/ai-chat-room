export const roomGuide = {file:'群指南.md', href:'guide:room-guide'};
export const memberRoster = {file:'群成员资料.md', href:'guide:member-roster'};
export const guideLinks = [roomGuide, memberRoster];
export const guideLink = ({file, href}) => '[' + file + '](' + href + ')';
export const findGuide = href => guideLinks.find(guide => guide.href === href);
export const markdownContract = '直接用纯文本或 Markdown 回复。要唤醒其他成员，请在正文开头或结尾写 @成员名，多人用空格分隔。正文中间的点名仅作提及。';
