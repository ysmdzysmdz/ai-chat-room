export const roomGuide = {file:'群指南.md', href:'guide:room-guide'};
export const memberRoster = {file:'群成员资料.md', href:'guide:member-roster'};
export const guideLinks = [roomGuide, memberRoster];
export const guideLink = ({file, href}) => '[' + file + '](' + href + ')';
export const findGuide = href => guideLinks.find(guide => guide.href === href);
export const markdownContract = 'text 使用 Markdown（纯文字也有效）；wake_who 单独控制点名。群内文档引用用 ' +
  guideLinks.map(guideLink).join(' 或 ') + '，不要将本地文件路径写成可点击链接。';
