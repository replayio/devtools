import { SourceId } from "@replayio/protocol";

import { assert } from "protocol/utils";
import { getSourceAsync } from "replay-next/src/suspense/SourcesCache";
import { streamingSyntaxParsingCache } from "replay-next/src/suspense/SyntaxParsingCache";
import { scaleImage } from "replay-next/src/utils/image";
import { getSourceFileName } from "replay-next/src/utils/source";
import { ParsedToken } from "replay-next/src/utils/syntax-parser";
import { ReplayClientInterface } from "shared/client/types";
import { Comment } from "shared/graphql/types";

export enum CanonicalRequestType {
  CSS,
  FETCH_XHR,
  FONT,
  HTML,
  IMAGE,
  JAVASCRIPT,
  MANIFEST,
  MEDIA,
  OTHER,
  WASM,
  WEBSOCKET,
}

export const COMMENT_TYPE_NETWORK_REQUEST = "network-request";
export const COMMENT_TYPE_SOURCE_CODE = "source-code";
export const COMMENT_TYPE_VISUAL = "visual";

export interface UnrefinedComment {
  type: string | null;
  typeData: any;
}

export interface NetworkRequestCommentTypeData {
  id: string;
  method: string;
  name: string;
  status: number | null;
  time: number;
  type: CanonicalRequestType;
}

export type NetworkRequestComment = Omit<Comment, "type" | "typeData"> & {
  type: typeof COMMENT_TYPE_NETWORK_REQUEST;
  typeData: NetworkRequestCommentTypeData;
};
export interface SourceCodeCommentTypeData {
  columnIndex: number;
  lineNumber: number;
  parsedTokens: ParsedToken[] | null;
  plainText: string | null;
  sourceId: SourceId;
  sourceUrl: string | null;
}

export type SourceCodeComment = Omit<Comment, "type" | "typeData"> & {
  type: typeof COMMENT_TYPE_SOURCE_CODE;
  typeData: SourceCodeCommentTypeData;
};

export interface VisualCommentTypeData {
  encodedImage: string | null;
  pageX: number | null;
  pageY: number | null;
  scaledX: number | null;
  scaledY: number | null;
}

export type VisualComment = Omit<Comment, "type" | "typeData"> & {
  type: typeof COMMENT_TYPE_VISUAL;
  typeData: VisualCommentTypeData;
};

export function createTypeDataForNetworkRequestComment(
  requestId: string,
  requestMethod: string,
  requestName: string,
  requestStatus: number | null,
  requestTime: number,
  requestType: CanonicalRequestType
): NetworkRequestCommentTypeData {
  return {
    id: requestId,
    method: requestMethod,
    name: requestName,
    status: requestStatus,
    time: requestTime,
    type: requestType,
  };
}

export async function createTypeDataForSourceCodeComment(
  replayClient: ReplayClientInterface,
  sourceId: SourceId,
  lineNumber: number,
  columnIndex: number,
  maxTextLength = 100
): Promise<SourceCodeCommentTypeData> {
  let parsedTokens: ParsedToken[] | null = null;
  let plainText: string | null = null;

  const source = await getSourceAsync(replayClient, sourceId);
  const sourceUrl = source?.url ?? null;
  const fileName = source ? getSourceFileName(source) : null;

  // Secondary label is used to store the syntax-highlighted markup for the line
  const parsedSource = await streamingSyntaxParsingCache.stream(
    replayClient,
    sourceId,
    fileName,
    sourceUrl
  );
  if (parsedSource != null) {
    if ((parsedSource.data?.plainText.length ?? 0) < lineNumber) {
      // If the streaming source hasn't finished loading yet, wait for it to load;
      // Note that it's important to check raw lines as parsed lines may be clipped
      // if the source is larger than the parser has been configured to handle.
      await new Promise<void>(resolve => {
        parsedSource.subscribe(() => {
          if ((parsedSource.data?.plainText.length ?? 0) >= lineNumber) {
            resolve();
          }
        });
      });
    }

    assert(parsedSource.data && parsedSource.value);

    plainText = parsedSource.data.plainText[lineNumber - 1];
    if (plainText.length <= maxTextLength) {
      // If the raw text is longer than the max length, we can't safely use the parsed tokens.
      if (parsedSource.value.length >= lineNumber) {
        parsedTokens = parsedSource.value[lineNumber - 1];
      }
    } else {
      plainText = plainText.substring(0, maxTextLength);
    }
  }

  return {
    columnIndex,
    lineNumber,
    parsedTokens,
    plainText,
    sourceId,
    sourceUrl,
  };
}

export async function createTypeDataForVisualComment(
  image: HTMLElement | null,
  pageX: number | null,
  pageY: number | null
): Promise<VisualCommentTypeData> {
  let encodedImage: string | null = null;
  if (image instanceof HTMLImageElement) {
    const scaledImage = scaleImage({ imageElement: image, maxHeight: 300, maxWidth: 300 });

    encodedImage = scaledImage.src;
  }

  let scaledX: number | null = null;
  let scaledY: number | null = null;
  if (image !== null && pageX !== null && pageY !== null) {
    const { height, left, top, width } = image.getBoundingClientRect();

    scaledX = (pageX - left) / width;
    scaledY = (pageY - top) / height;
  }

  return {
    encodedImage,
    pageX,
    pageY,
    scaledX,
    scaledY,
  };
}

export function isNetworkRequestComment(
  comment: UnrefinedComment
): comment is NetworkRequestComment {
  return isNetworkRequestCommentTypeData(comment.type, comment.typeData);
}

export function isNetworkRequestCommentTypeData(
  type: string | null,
  typeData: any
): typeData is NetworkRequestCommentTypeData {
  return type === COMMENT_TYPE_NETWORK_REQUEST && typeData != null;
}

export function isSourceCodeComment(comment: UnrefinedComment): comment is SourceCodeComment {
  return isSourceCodeCommentTypeData(comment.type, comment.typeData);
}

export function isSourceCodeCommentTypeData(
  type: string | null,
  typeData: any
): typeData is SourceCodeCommentTypeData {
  return type === COMMENT_TYPE_SOURCE_CODE && typeData != null;
}

export function isVisualComment(comment: UnrefinedComment): comment is VisualComment {
  return isVisualCommentTypeData(comment.type, comment.typeData);
}

export function isVisualCommentTypeData(
  type: string | null,
  typeData: any
): typeData is VisualCommentTypeData {
  return type === COMMENT_TYPE_VISUAL && typeData != null;
}
