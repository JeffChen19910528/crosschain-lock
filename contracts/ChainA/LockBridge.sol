// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/**
 * @title LockBridge
 * @dev Chain A 側：接受用戶鎖定資產，發出 CrossChainRequest 事件
 *      Oracle 監聽此事件後，在 Chain B 觸發釋放
 *      使用 nonce + mutex 實現 lock 序列化，防止併發重放
 */
contract LockBridge {
    address public owner;
    bool private locked;                         // re-entrancy guard
    uint256 public nextNonce;                    // 嚴格遞增 nonce

    // requestId => 是否已處理
    mapping(bytes32 => bool) public processedRequests;

    struct LockRecord {
        address sender;
        uint256 amount;
        uint256 nonce;
        uint256 timestamp;
        bool released;
    }

    mapping(bytes32 => LockRecord) public lockRecords;

    event CrossChainRequest(
        bytes32 indexed requestId,
        address indexed sender,
        uint256 amount,
        uint256 nonce,
        address targetAddress
    );

    event LockConfirmed(bytes32 indexed requestId);

    modifier onlyOwner() {
        require(msg.sender == owner, "Not owner");
        _;
    }

    modifier noReentrant() {
        require(!locked, "Reentrant call");
        locked = true;
        _;
        locked = false;
    }

    constructor() {
        owner = msg.sender;
    }

    /**
     * @dev 鎖定 ETH 並發送跨鏈請求
     * @param targetAddress Chain B 上的接收地址
     */
    function lockAndBridge(address targetAddress)
        external
        payable
        noReentrant
    {
        require(msg.value > 0, "Amount must be > 0");
        require(targetAddress != address(0), "Invalid target");

        uint256 currentNonce = nextNonce++;
        bytes32 requestId = keccak256(
            abi.encodePacked(msg.sender, msg.value, currentNonce, block.timestamp)
        );

        require(!processedRequests[requestId], "Duplicate request");
        processedRequests[requestId] = true;

        lockRecords[requestId] = LockRecord({
            sender: msg.sender,
            amount: msg.value,
            nonce: currentNonce,
            timestamp: block.timestamp,
            released: false
        });

        emit CrossChainRequest(requestId, msg.sender, msg.value, currentNonce, targetAddress);
        emit LockConfirmed(requestId);
    }

    /**
     * @dev Oracle 回呼確認釋放完成
     */
    function confirmRelease(bytes32 requestId) external onlyOwner {
        require(lockRecords[requestId].sender != address(0), "Request not found");
        lockRecords[requestId].released = true;
    }

    function getBalance() external view returns (uint256) {
        return address(this).balance;
    }

    receive() external payable {}
}
